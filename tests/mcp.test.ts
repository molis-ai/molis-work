import "./fixtures/own-home.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pageText } from "./fixtures/page-text.js";
import {
  CATALOG_SCHEMA_VERSION, LocalProjectDatabase,
  changeMcpClientCredential, createMcpClientProof, dispatchCli, projectActionAvailability, readCliJsonPayload, rememberUiLocale, requireMcpRuntimeContextHost, withCliText,
} from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import {
  RUNTIME_MCP_TOOLS, createMcpRuntimeContextHandlers, handleMcpMessage, serveMcpStdio, validateMolisWorkMcpLauncher,
} from "@molis-ai/molis-work-app-mcp";
import { withImCache } from "../apps/local-host/dist/cloud-im-client.js";
import { actionGatewayHomeId } from "../apps/local-host/dist/action-gateway.js";
import { serveRuntimeContext } from "../apps/local-host/dist/mcp-context-gateway.js";
import { hostInstaller } from "../apps/local-host/dist/host-installer.js";
import { runLocalServiceCli } from "../apps/local-host/dist/cli-host.js";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test, { describe, it } from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { MolisWorkServer, runtimeContextHostFromEnvironment } from "../apps/desktop/launchers/mcp/server.js";



describe("mcp runtime surface and catalog reader", () => {
it("defaults to a Runtime-only tool surface", async () => {
    const server = new MolisWorkServer();
    const init = await server.handleMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {} },
    });
    const initialized = init as {
      result: {
        serverInfo: { name: string };
        capabilities: { resources: { subscribe: boolean; listChanged: boolean } };
      };
    };
    assert.equal(initialized.result.serverInfo.name, "molis-work-mcp");
    assert.deepEqual(initialized.result.capabilities.resources, { subscribe: false, listChanged: false });
    const tools = await server.handleMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    });
    const listedTools = (
      tools as {
        result: {
          tools: Array<{
            name: string;
            description: string;
            inputSchema: {
              properties?: Record<string, unknown>;
              required?: string[];
            };
          }>;
        };
      }
    ).result.tools;
    const names = listedTools.map((t) => t.name);
    const retired = [
      "molis_work_v1_contract", "molis_work_v1_available", "molis_work_v1_select_goal", "molis_work_v1_claim",
      "molis_work_v1_claim_renew", "molis_work_v1_release", "molis_work_v1_run_start", "molis_work_v1_run_report",
      "molis_work_v1_draft_dialogue_start", "molis_work_v1_draft_dialogue_turn", "molis_work_v1_draft_dialogue_resume",
      "molis_work_v1_evidence_submit", "molis_work_v1_evidence_correct", "molis_work_v1_review_submit",
      "molis_work_v1_revalidate", "molis_work_v1_rework_request", "molis_work_v1_complete",
      "molis_work_v1_contract_propose", "molis_work_v1_candidate_submit", "molis_work_v1_dependency_propose",
      "molis_work_v1_create_goal", "molis_work_v1_goal_intent_create", "molis_work_v1_goal_list", "molis_work_v1_goal_state",
      "molis_work_v1_event_note", "molis_work_v1_event_report", "molis_work_v1_goal_trash", "molis_work_v1_goal_restore",
      "molis_work_v1_planning_methods", "molis_work_v1_functions_list", "molis_work_v1_functions_describe", "molis_work_v1_functions_invoke",
    ];
    for (const name of retired) assert.ok(!names.includes(name), name);
    for (const name of [
      "molis_work_v1_project_delete", "molis_work_v1_context_resolve",
    ]) assert.ok(names.includes(name), name);
    for (const action of ["molis_work_v1_action_goals.tree.submit", "molis_work_v1_action_goals.tree.read", "molis_work_v1_action_goals.tree.check", "molis_work_v1_action_goals.active.set", "molis_work_v1_action_goals.trash.set", "molis_work_v1_action_goals.trash.list", "molis_work_v1_action_goals.create", "molis_work_v1_action_goals.list", "molis_work_v1_action_goals.note", "molis_work_v1_action_goals.state.read", "molis_work_v1_action_goals.events.list", "molis_work_v1_action_goals.events.read", "molis_work_v1_action_goals.events.configure", "molis_work_v1_action_goals.events.report", "molis_work_v1_action_goals.progress.record", "molis_work_v1_action_goals.concerns.apply", "molis_work_v1_action_goals.decisions.request", "molis_work_v1_action_goals.decisions.cite", "molis_work_v1_action_goals.agreement.set", "molis_work_v1_action_goals.closure.submit", "molis_work_v1_action_goals.work.resume"]) {
      assert.equal(names.includes(action), false, "Goals action tools require a bound project and explicit action grants");
    }
    assert.ok(!names.some((name) => !name.startsWith("molis_work_v1_")));
    assert.ok(listedTools.every((tool) => !("database_path" in (tool.inputSchema.properties ?? {}))));
    assert.ok(listedTools.every((tool) => !("project_id" in (tool.inputSchema.properties ?? {})) || tool.name.startsWith("molis_work_v1_context_") || tool.name === "molis_work_v1_project_delete"));
  });

it("returns structured reader-too-old diagnostics without exposing the catalog path", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "molis-work-mcp-reader-too-old-"));
    const home = path.join(directory, "home", ".molis-work");
    try {
      const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
      await catalog.createProject({ display_name: "保留项目", actor_id: "user" });
      catalog.close();
      const databasePath = path.join(home, "projects", "catalog.db");
      const futureSchema = CATALOG_SCHEMA_VERSION + 1;
      const future = openTestSqlite(databasePath);
      try {
        future.prepare("UPDATE catalog_meta SET value = ? WHERE key = 'schema_version'").run(String(futureSchema));
      } finally {
        future.close();
      }

      const runtime = new MolisWorkServer("runtime", null, {
        homeDirectory: home,
        runtimeContext: {
          runtime_id: "codex",
          stable_work_context_id: "reader-too-old-session",
          host_declares_stable: true,
        },
        webBaseUrl: "http://127.0.0.1:4173",
      });
      const response = await runtime.handleMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "molis_work_v1_context_resolve", arguments: {} },
      }) as { result: { isError: boolean; content: Array<{ text: string }> } };
      const errorText = response.result.content[0]?.text ?? "";
      assert.equal(response.result.isError, true);
      assert.match(errorText, /"code":"storage\.schema_version_mismatch"/);
      assert.match(errorText, new RegExp(`"found":${futureSchema}`));
      assert.match(errorText, new RegExp(`"expected":${CATALOG_SCHEMA_VERSION}`));
      assert.doesNotMatch(errorText, new RegExp(databasePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

it("does not restore the removed static Runtime DB connection from environment", () => {
    const keys = [
      "MOLIS_WORK_DATABASE",
      "MOLIS_WORK_PROJECT_ID",
      "MOLIS_WORK_WEB_URL",
      "MOLIS_WORK_RUNTIME_ID",
    ] as const;
    const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    try {
      process.env.MOLIS_WORK_DATABASE = "/tmp/legacy-molis-work.db";
      process.env.MOLIS_WORK_PROJECT_ID = "legacy-board";
      process.env.MOLIS_WORK_WEB_URL = "http://127.0.0.1:4173";
      delete process.env.MOLIS_WORK_RUNTIME_ID;
      const runtime = new MolisWorkServer("runtime");
      assert.deepEqual(runtime.runtimeConnection, null);
      assert.equal(runtime.runtimeContextHost, null);
    } finally {
      for (const key of keys) {
        const value = previous[key];
        if (value == null) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

describe("mcp management database scope", () => {
it("a management call that names no database fails instead of using a path under the working directory", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "molis-work-mcp-no-default-"));
    const previousCwd = process.cwd();
    const previousDatabase = process.env.MOLIS_WORK_DATABASE;
    delete process.env.MOLIS_WORK_DATABASE;
    process.chdir(directory);
    const management = new MolisWorkServer("management");
    try {
      // No management tool creates a database (44B); with no path given, none is guessed either.
      for (const named of [{}, { database_path: "" }, { database_path: "  " }, { database_path: 5 }]) {
        await assert.rejects(
          () => management.callTool("molis_work_v1_review_request", { project_id: "no-default", request_id: "r", ...named }),
          (error: unknown) => error instanceof ActionError && error.code === "mcp.path_required" && error.text_key === "common.error.invalid",
          JSON.stringify(named),
        );
      }
      assert.deepEqual(fs.readdirSync(directory), [], "nothing is created relative to the working directory");
      // The environment variable is an explicit path, so it is honoured: the call now reaches the missing file.
      const named = path.join(directory, "named", "project.db");
      process.env.MOLIS_WORK_DATABASE = named;
      await assert.rejects(
        () => management.callTool("molis_work_v1_review_request", { project_id: "no-default", request_id: "r" }),
        (error: unknown) => error instanceof ActionError && error.code === "mcp.not_found" && error.text_key === "workbench.mcp-access.project-gone",
      );
      assert.equal(fs.existsSync(named), false, "the named path was not created");
      assert.deepEqual(fs.readdirSync(directory), []);
    } finally {
      process.chdir(previousCwd);
      if (previousDatabase === undefined) delete process.env.MOLIS_WORK_DATABASE; else process.env.MOLIS_WORK_DATABASE = previousDatabase;
      await management.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

it("a management call takes its database from database_path before MOLIS_WORK_DATABASE", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "molis-work-mcp-argument-over-environment-"));
    const previousDatabase = process.env.MOLIS_WORK_DATABASE;
    const fromArgument = path.join(directory, "from-argument.db");
    const host = new MolisWorkLocalHost({ homeDirectory: directory, completeText: null });
    const management = new MolisWorkServer("management", null, null, host);
    try {
      // The environment variable names a database that exists; the argument names one that does not and no management tool creates one (44B).
      // The refusal is the missing argument path's: had the environment's database been used, the call would have found it.
      const project = await host.configurePersonalPlanning(directory, withMolisWorkProjectCatalog)({ homeDirectory: directory }, catalog => catalog.createProject({ display_name: "环境里的库", actor_id: "user" }));
      process.env.MOLIS_WORK_DATABASE = project.database_path;
      await assert.rejects(
        () => management.callTool("molis_work_v1_review_request", { database_path: fromArgument, project_id: "project/argument-first", request_id: "r" }),
        (error: unknown) => error instanceof ActionError && error.code === "mcp.not_found" && error.text_key === "workbench.mcp-access.project-gone",
      );
      assert.equal(fs.existsSync(fromArgument), false, "nothing was created at the named path");
    } finally {
      if (previousDatabase === undefined) delete process.env.MOLIS_WORK_DATABASE; else process.env.MOLIS_WORK_DATABASE = previousDatabase;
      await management.close();
      await host.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

it("a management call that names no project_id runs as database:<path>, and a later name for the same database conflicts with it", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "molis-work-mcp-database-project-"));
    const host = new MolisWorkLocalHost({ homeDirectory: directory, completeText: null });
    const management = new MolisWorkServer("management", null, null, host);
    try {
      const project = await host.configurePersonalPlanning(directory, withMolisWorkProjectCatalog)({ homeDirectory: directory }, catalog => catalog.createProject({ display_name: "没有项目号", actor_id: "user" }));
      // W3-07-4-02: inspect the real facts without binding the Host to the catalog's project name first.
      const facts = () => {
        const store = new LocalProjectDatabase(project.database_path, { existingOnly: true });
        // S8b: a new project has its root row and no plugin partition libraries yet, so the facts are project_root and events.
        try { return { root: store.db.prepare("SELECT * FROM project_root").all(), events: store.readEventsDescending(project.project_id) }; }
        finally { store.close(); }
      };
      const before = facts();
      // The protected request must name the project it runs in.
      await assert.rejects(() => management.callTool("molis_work_v1_review_request", { database_path: project.database_path, request_id: "r" }),
        { code: "actions.scope_mismatch" });
      await assert.rejects(() => management.callTool("molis_work_v1_review_request", { database_path: project.database_path, project_id: project.project_id, request_id: "r" }),
        (error: unknown) => error instanceof ActionError && error.code === "host.project_identity_conflict" && error.text_key === "common.error.invalid"
          // The other raise site of this code is "Project already bound to another storage location": this one is the same storage key under another project.
          && error.message.includes("Storage key maps to different projects"));
      assert.deepEqual(facts(), before, "both refusals preserve the original project facts");
      assert.deepEqual(host.callLog!.recent(), [], "project pre-open and scope/identity refusal invoke no action or typed business capability");
    } finally {
      await management.close();
      await host.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("mcp contexts and resources", () => {
it("keeps Molis Work Session, native Runtime Session, surface and legacy work context separate", () => {
    const host = runtimeContextHostFromEnvironment({
      MOLIS_WORK_RUNTIME_ID: "codex",
      MOLIS_WORK_SESSION_ID: "session-molis-work",
      CODEX_THREAD_ID: "thread-native",
      MOLIS_WORK_PANEL_ID: "panel-surface",
      MOLIS_WORK_WORK_CONTEXT_ID: "host-work-context",
      MOLIS_WORK_WORK_CONTEXT_STABLE: "true",
      PWD: "/tmp/molis-work-session-identities",
    }, "/tmp/molis-work-session-identities");
    assert.ok(host);
    assert.equal(host.molisWorkSessionId, "session-molis-work");
    assert.equal(host.nativeRuntimeSessionId, "thread-native");
    assert.equal(host.panelId, "panel-surface");
    assert.equal(host.hostWorkContextId, "host-work-context");
    assert.equal(host.runtimeContext.stable_work_context_id, "host-work-context");
  });

it("unknown method", async () => {
    const server = new MolisWorkServer();
    const result = await server.handleMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "foo",
      params: {},
    });
    assert.equal((result as { error: { code: number } }).error.code, -32601);
  });

it("serves empty resource and resource-template lists for clients that enumerate them", async () => {
    const server = new MolisWorkServer();
    const resources = await server.handleMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "resources/list",
      params: {},
    });
    assert.deepEqual(
      (resources as { result: { resources: unknown[] } }).result.resources,
      [],
    );
    const templates = await server.handleMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "resources/templates/list",
      params: {},
    });
    assert.deepEqual(
      (templates as { result: { resourceTemplates: unknown[] } }).result.resourceTemplates,
      [],
    );
  });
});

async function runtimeCatalogFixture(homeDirectory: string) {
  let withCatalog = withMolisWorkProjectCatalog;
  const availability = projectActionAvailability((options, run) => withCatalog(options, run), homeDirectory);
  const localHost = new MolisWorkLocalHost({ homeDirectory, actionAvailability: availability, 
    workspacesFor: projectId => withCatalog({ homeDirectory }, catalog => catalog.listWorkspaceDirectory(projectId)) });
  const access = localHost.ensureWebCatalog(homeDirectory, openMolisWorkProjectCatalog);
  withCatalog = localHost.configurePersonalPlanning(homeDirectory, access.withCatalog);
  const catalog = await withCatalog({ homeDirectory }, current => current);
  const runtimes: MolisWorkServer[] = [];
  return { catalog, localHost,
    runtime(host: ConstructorParameters<typeof MolisWorkServer>[2]) {
      const runtime = new MolisWorkServer("runtime", null, host, localHost); runtimes.push(runtime); return runtime;
    },
    async close() {
      const failures: unknown[] = [];
      for (const runtime of runtimes) { try { await runtime.close(); } catch (error) { failures.push(error); } }
      try { await localHost.close(); } catch (error) { failures.push(error); }
      if (failures.length) throw new AggregateError(failures, "Runtime fixture cleanup failed");
    },
  };
}

describe("mcp project deletion", () => {
it("lets the current Runtime list, unbind, and separately confirm project deletion", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "molis-work-mcp-project-lifecycle-"));
    const home = path.join(directory, "home", ".molis-work");
    const fixture = await runtimeCatalogFixture(home);
    const { catalog } = fixture;
    const call = async (server: MolisWorkServer, name: string, args: Record<string, unknown>) =>
      server.handleMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }) as Promise<{ result: { isError: boolean; content: Array<{ text: string }> } }>;
    try {
      const removable = await catalog.createProject({ display_name: "当前要删除的项目", actor_id: "user" });
      const preserved = await catalog.createProject({ display_name: "保留项目", actor_id: "user" });
      const host = {
        homeDirectory: home,
        runtimeContext: {
          runtime_id: "codex",
          stable_work_context_id: "project-lifecycle-entry",
          host_declares_stable: true,
        },
      };
      const runtime = fixture.runtime(host);
      const readConnection = () => runtime.runtimeConnection;

      const listed = await call(runtime, "molis_work_v1_context_list_projects", {});
      assert.equal(listed.result.isError, false, listed.result.content[0]?.text);
      const listedPayload = JSON.parse(listed.result.content[0]?.text ?? "{}") as {
        current_project: unknown;
        projects: Array<{ project_id: string; database_path?: string }>;
      };
      assert.equal(listedPayload.current_project, null);
      assert.deepEqual(listedPayload.projects.map((project) => project.project_id).sort(), [
        removable.project_id,
        preserved.project_id,
      ].sort());
      assert.ok(listedPayload.projects.every((project) => project.database_path === undefined));

      await assert.rejects(runtime.callTool("molis_work_v1_context_bind", { project_id: ` ${removable.project_id}` }),
        { code: "actions.input_invalid", text_key: "common.error.invalid" });
      assert.equal(readConnection(), null);
      const bound = await call(runtime, "molis_work_v1_context_bind", {
        project_id: removable.project_id,
      });
      assert.equal(bound.result.isError, false, bound.result.content[0]?.text);
      assert.equal(readConnection()?.projectId, removable.project_id);

      const unbound = await call(runtime, "molis_work_v1_context_unbind", {
      });
      assert.equal(unbound.result.isError, false, unbound.result.content[0]?.text);
      const unboundPayload = JSON.parse(unbound.result.content[0]?.text ?? "{}") as {
        changed: boolean;
        unbound_project: { project_id: string } | null;
      };
      assert.equal(unboundPayload.changed, true);
      assert.equal(unboundPayload.unbound_project?.project_id, removable.project_id);
      assert.deepEqual(runtime.runtimeConnection, null);
      assert.equal(fs.existsSync(removable.database_path), true);

      const rebound = await call(runtime, "molis_work_v1_context_bind", {
        project_id: removable.project_id,
      });
      assert.equal(rebound.result.isError, false, rebound.result.content[0]?.text);
      assert.equal(readConnection()?.projectId, removable.project_id);

      const deniedDelete = await call(runtime, "molis_work_v1_project_delete", {
        project_id: removable.project_id,
        delete_confirmed: false,
        idempotency_key: "mcp-delete-current-project",
      });
      assert.equal(deniedDelete.result.isError, true);
      const refusal = JSON.parse(deniedDelete.result.content[0]?.text ?? "{}");
      assert.equal(refusal.code, "catalog.delete_confirmation_required");
      assert.equal(refusal.text_key, "workbench.project-settings.error.confirm-deletion");
      assert.equal(fs.existsSync(removable.database_path), true);

      // SSC-23: MCP has no dialog to ask, so the files in the project's default output directory stay, even when the request asks to delete them.
      const output = path.join(fs.realpathSync(home), "outputs", removable.project_id);
      fs.mkdirSync(output, { recursive: true });
      fs.writeFileSync(path.join(output, "notes.md"), "the person's file");
      const deleted = await call(runtime, "molis_work_v1_project_delete", {
        project_id: removable.project_id,
        delete_confirmed: true,
        idempotency_key: "mcp-delete-current-project",
        output_files: "delete",
      });
      assert.equal(deleted.result.isError, false, deleted.result.content[0]?.text);
      const deletedPayload = JSON.parse(deleted.result.content[0]?.text ?? "{}") as {
        replayed: boolean; kept_output_directory?: string;
        deletion: { project_id: string; deleted_binding_count: number; staged_directory?: string; owner_steps: Array<{ owner_id: string }> };
      };
      assert.equal(fs.readFileSync(path.join(output, "notes.md"), "utf8"), "the person's file");
      assert.equal(deletedPayload.kept_output_directory, output, "the answer says where the files were left");
      assert.equal(deletedPayload.deletion.owner_steps.some(step => step.owner_id === "project-output"), false, "no step deletes them later");
      assert.equal(deletedPayload.replayed, false);
      assert.equal(deletedPayload.deletion.project_id, removable.project_id);
      // The Session binding and the project's own default output membership (every project has one, SSC-20).
      assert.equal(deletedPayload.deletion.deleted_binding_count, 2);
      assert.equal(deletedPayload.deletion.staged_directory, undefined);
      assert.deepEqual(runtime.runtimeConnection, null);
      assert.equal(fs.existsSync(removable.database_path), false);

      const replay = await call(runtime, "molis_work_v1_project_delete", {
        project_id: removable.project_id,
        delete_confirmed: true,
        idempotency_key: "mcp-delete-current-project",
      });
      assert.equal(replay.result.isError, false, replay.result.content[0]?.text);
      assert.equal((JSON.parse(replay.result.content[0]?.text ?? "{}") as { replayed: boolean }).replayed, true);

      const resolved = await call(runtime, "molis_work_v1_context_resolve", {});
      assert.equal(resolved.result.isError, false, resolved.result.content[0]?.text);
      assert.match(resolved.result.content[0]?.text ?? "", /unknown_context/);
      const afterDelete = await call(runtime, "molis_work_v1_context_list_projects", {});
      assert.equal(afterDelete.result.isError, false, afterDelete.result.content[0]?.text);
      assert.match(afterDelete.result.content[0]?.text ?? "", new RegExp(preserved.project_id));
      assert.doesNotMatch(afterDelete.result.content[0]?.text ?? "", new RegExp(removable.project_id));
    } finally {
      await fixture.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});



describe("mcp directory relations", () => {
it("SRB-16 context_unbind reports a directory relation the person made as kept and takes back the one the tool brought in", async () => {
    const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "molis-work-mcp-directory-source-")));
    const home = path.join(directory, "home", ".molis-work");
    const own = path.join(directory, "person-workspace"), brought = path.join(directory, "tool-workspace");
    fs.mkdirSync(own, { recursive: true });
    fs.mkdirSync(brought, { recursive: true });
    const fixture = await runtimeCatalogFixture(home);
    const { catalog } = fixture;
    const call = async (server: MolisWorkServer, name: string, args: Record<string, unknown>) =>
      server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) as Promise<{ result: { isError: boolean; content: Array<{ text: string }> } }>;
    const runtimeIn = (workspace: string, session: string) => fixture.runtime({ homeDirectory: home,
      runtimeContext: { runtime_id: "codex", stable_work_context_id: session, host_declares_stable: true, workspace: { canonical_path: workspace, realpath_verified: false } } });
    const payload = (reply: { result: { isError: boolean; content: Array<{ text: string }> } }) => {
      assert.equal(reply.result.isError, false, reply.result.content[0]?.text);
      return JSON.parse(reply.result.content[0]?.text ?? "{}") as { changed: boolean; unbound_project: unknown; kept?: { code: string; message: string } };
    };
    // Only the two folders this case links: every project also has its default output directory, which is not under test here.
    const person = (project: string) => catalog.listWorkspaceDirectory(project).filter(record => [own, brought].includes(record.canonical_path))
      .map(record => [path.basename(record.canonical_path), record.person_project_ids]);
    try {
      const project = await catalog.createProject({ display_name: "目录来源", actor_id: "user" });
      catalog.addWorkspaceProject({ canonical_path: own, project_id: project.project_id, actor_id: LOCAL_PERSON_ACTOR_ID });
      const inOwn = runtimeIn(own, "own-entry"), inBrought = runtimeIn(brought, "brought-entry");
      const arguments_ = { binding_scope: "workspace_default", project_id: project.project_id };
      assert.equal((await call(inOwn, "molis_work_v1_context_bind", { project_id: project.project_id })).result.isError, false);
      assert.equal((await call(inBrought, "molis_work_v1_context_bind", { project_id: project.project_id })).result.isError, false);
      assert.deepEqual(person(project.project_id).sort(), [["person-workspace", [project.project_id]], ["tool-workspace", []]]);

      // Removing a tool-set default can succeed while the person's folder link remains.
      assert.equal((await call(inOwn, "molis_work_v1_context_bind", arguments_)).result.isError, false);
      for (const [index, locale] of (["ja", "en", "zh"] as const).entries()) {
        rememberUiLocale(home, locale);
        const result = payload(await call(inOwn, "molis_work_v1_context_unbind", arguments_));
        assert.equal(result.changed, index === 0, "only the first call removes the default");
        assert.deepEqual(result.unbound_project, result.changed ? { project_id: project.project_id, display_name: project.display_name } : null);
        assert.equal(result.kept?.code, "work.context.person_relation_kept");
        assert.deepEqual(person(project.project_id).sort(), [["person-workspace", [project.project_id]], ["tool-workspace", []]]);
        assert.equal(result.kept?.message, pageText(locale)("workbench.private-work-context.error.person-kept"));
      }

      const removed = payload(await call(inBrought, "molis_work_v1_context_unbind", arguments_));
      assert.equal(removed.changed, true);
      assert.equal(removed.kept, undefined);
      assert.deepEqual(person(project.project_id), [["person-workspace", [project.project_id]]]);
    } finally {
      await fixture.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});



describe("mcp confirmed Session bindings", () => {
it("W1-18-SESSION-CONFIRM-01 connects through the one linked workspace project and keeps confirmed Session bindings local", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "molis-work-mcp-workspace-routing-"));
    const home = path.join(directory, "home", ".molis-work");
    const workspace = path.join(directory, "ordinary-workspace");
    fs.mkdirSync(workspace, { recursive: true });
    const fixture = await runtimeCatalogFixture(home);
    const { catalog } = fixture;
    const host = runtimeContextHostFromEnvironment({
      MOLIS_WORK_RUNTIME_ID: "codex",
      MOLIS_WORK_HOME: home,
      PWD: workspace,
    }, workspace)!;
    const runtime = fixture.runtime(host);
    const call = async (
      server: MolisWorkServer,
      name: string,
      args: Record<string, unknown>,
      meta?: Record<string, unknown>,
    ) => server.handleMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args, ...(meta ? { _meta: meta } : {}) },
    }) as Promise<{ result: { isError: boolean; content: Array<{ text: string }> } }>;
    try {
      const first = await catalog.createProject({ display_name: "目录默认项目", actor_id: "user" });
      const second = await catalog.createProject({ display_name: "同目录临时项目", actor_id: "user" });

      const unbound = await call(runtime, "molis_work_v1_context_resolve", {});
      assert.equal(unbound.result.isError, false, unbound.result.content[0]?.text);
      const defaultBound = await call(runtime, "molis_work_v1_context_bind", {
        project_id: first.project_id,
      });
      assert.equal(defaultBound.result.isError, false, defaultBound.result.content[0]?.text);

      // A restart ends the previous process first: one Home has one Runtime owner per process.
      await runtime.close();
      const restarted = fixture.runtime(host);
      const historyCandidate = await call(restarted, "molis_work_v1_context_resolve", {});
      const candidatePayload = JSON.parse(historyCandidate.result.content[0]?.text ?? "{}") as {
        status: string;
        connection: { project_id: string } | null;
        suggested_projects: Array<{ project_id: string }>;
      };
      // The bind linked the folder to the first project, its only one: a later Session there connects to it (user decision 2026-12-10).
      assert.equal(candidatePayload.status, "bound");
      assert.equal(candidatePayload.connection?.project_id, first.project_id);

      // BLIND-14: workspace_default stores a directory-level default project for this cwd, persisted across restarts and new sessions;
      // an explicit session binding overrides it for that session alone.
      const explicitDefault = await call(restarted, "molis_work_v1_context_bind", {
        project_id: first.project_id,
        binding_scope: "workspace_default",
      });
      assert.equal(explicitDefault.result.isError, false, explicitDefault.result.content[0]?.text);
      assert.match(explicitDefault.result.content[0]?.text ?? "", new RegExp(first.project_id));
      await restarted.close();
      const afterDefaultRestart = fixture.runtime(host);
      const restored = await call(afterDefaultRestart, "molis_work_v1_context_resolve", {});
      const restoredPayload = JSON.parse(restored.result.content[0]?.text ?? "{}") as {
        status: string;
        connection: { project_id: string } | null;
        suggested_projects: Array<{ project_id: string }>;
      };
      assert.equal(restoredPayload.status, "bound");
      assert.equal(restoredPayload.connection?.project_id, first.project_id);

      const sessionA = { threadId: "codex-thread-a" };
      const sessionB = { threadId: "codex-thread-b" };
      const override = await call(afterDefaultRestart, "molis_work_v1_context_bind", {
        project_id: second.project_id,
        binding_scope: "session",
      }, sessionA);
      assert.equal(override.result.isError, false, override.result.content[0]?.text);
      assert.match(override.result.content[0]?.text ?? "", new RegExp(second.project_id));

      const otherSession = await call(afterDefaultRestart, "molis_work_v1_context_resolve", {}, sessionB);
      const otherPayload = JSON.parse(otherSession.result.content[0]?.text ?? "{}") as {
        status: string;
        connection: { project_id: string } | null;
      };
      assert.equal(otherPayload.status, "bound");
      assert.equal(otherPayload.connection?.project_id, first.project_id);
      const restoredOverride = await call(afterDefaultRestart, "molis_work_v1_context_resolve", {}, sessionA);
      assert.match(restoredOverride.result.content[0]?.text ?? "", new RegExp(second.project_id));
      await afterDefaultRestart.close();

      // BLIND-14: a fresh MCP server auto-connects on its very first project tool call (no manual context_resolve),
      // while still enforcing per-space client:use (C-09/C-11) and keeping the tool-bound directory read-only (SUP-03).
      const linkedDir = catalog.projectDirectories(first.project_id).directories.find(row => row.canonical_path === fs.realpathSync.native(workspace));
      assert.ok(linkedDir, "workspace_default keeps the folder linked to the project");
      assert.equal(linkedDir.access, "read", "SUP-03: an external tool's bound folder stays read-only until the person toggles it");
      catalog.addProjectPlugin({ project_id: first.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" });
      const firstCallDenied = fixture.runtime(host);
      try {
        const denied = await call(firstCallDenied, "molis_work_v1_action_goals.list", {}, { threadId: "fresh-auto-denied" });
        assert.equal(denied.result.isError, true, "C-09: client:use switch off still refuses project action even after auto-connect");
      } finally {
        await firstCallDenied.close();
      }
      await fixture.localHost.permissions!.service.patchToggle(
        { principal: { kind: "human", entry: "workbench" }, project_id: first.project_id },
        { scope: { kind: "partition", partitionId: first.project_id }, subjectKey: "mcp_client:runtime:codex", capability: "client:use", enabled: true },
      );
      const firstCallAllowed = fixture.runtime(host);
      try {
        const direct = await call(firstCallAllowed, "molis_work_v1_action_goals.list", {}, { threadId: "fresh-auto-allowed" });
        assert.equal(direct.result.isError, false, direct.result.content[0]?.text);
        assert.equal(firstCallAllowed.runtimeConnection?.projectId, first.project_id, "auto-connected to workspace_default on first tool call");
      } finally {
        await firstCallAllowed.close();
      }
    } finally {
      await fixture.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});

test("P1-47 / 3C #16: binding_scope enum is unified on workspace_default and rejects legacy/invalid values without unbinding another project", async () => {
  const bindTool = RUNTIME_MCP_TOOLS.find(tool => tool.name === "molis_work_v1_context_bind");
  const createTool = RUNTIME_MCP_TOOLS.find(tool => tool.name === "molis_work_v1_context_create_and_bind");
  const unbindTool = RUNTIME_MCP_TOOLS.find(tool => tool.name === "molis_work_v1_context_unbind");
  assert.ok(bindTool && createTool && unbindTool);
  for (const tool of [bindTool, createTool, unbindTool]) {
    const scope = (tool.inputSchema.properties as Record<string, { enum?: string[] }>).binding_scope;
    assert.deepEqual(scope?.enum, ["session", "workspace_default"], tool.name);
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "molis-pr37-binding-scope-"));
  const home = path.join(root, "home");
  const workspace = path.join(root, "repo");
  try {
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    const projA = await catalog.createProject({ display_name: "Alpha", actor_id: "user" });
    const projB = await catalog.createProject({ display_name: "Beta", actor_id: "user" });
    const host = {
      homeDirectory: home,
      webBaseUrl: "http://127.0.0.1:4173",
      runtimeContext: {
        runtime_id: "codex",
        stable_work_context_id: "sess-b",
        host_declares_stable: true,
        workspace: { canonical_path: workspace, realpath_verified: false },
      },
    };
    const context = { runtimeSessionId: "sess-b", runtimeSessionIdSource: "sessionId" as const };
    catalog.bindRuntimeContext({
      context: host.runtimeContext,
      project_id: projB.project_id,
      actor_id: "runtime:codex",
      binding_scope: "session",
    });
    catalog.close();

    // Direct handler path (embedded / non-preflight).
    const handlers = createMcpRuntimeContextHandlers({
      catalogs: {
        withCatalog: async (homeDirectory, operation) => {
          const opened = await openMolisWorkProjectCatalog({ homeDirectory });
          try { return await operation(opened); } finally { opened.close(); }
        },
      },
      connection: { connection: null, explicit: false, observe: () => "current", clear() {}, accept() {} },
      createError: (code, message) => new ActionError(code, message, { text_key: "common.error.invalid" }),
      requireHost: () => host,
      actorFor: () => "runtime:codex",
      authorizeBinding() {},
      deleteProject: async () => { throw new Error("unused"); },
      presentResolution: async (resolution) => JSON.stringify(resolution),
    });

    for (const badScope of ["workspace", "everywhere", "", 123, null]) {
      await assert.rejects(
        () => handlers.molis_work_v1_context_unbind({ project_id: projA.project_id, binding_scope: badScope }, context),
        (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid",
      );
      await assert.rejects(
        () => handlers.molis_work_v1_context_bind({ project_id: projA.project_id, binding_scope: badScope }, context),
        (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid",
      );
      await assert.rejects(
        () => handlers.molis_work_v1_context_create_and_bind({
          display_name: "Gamma",
          idempotency_key: "k-bad",
          binding_scope: badScope,
        }, context),
        (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid",
      );
    }

    // Embedded MolisWorkServer path must also reject legacy "workspace" without unbinding projB.
    const embedded = new MolisWorkServer("runtime", null, host);
    try {
      const reply = await embedded.handleMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "molis_work_v1_context_unbind",
          arguments: { project_id: projA.project_id, binding_scope: "workspace" },
          _meta: { sessionId: "sess-b" },
        },
      }) as { result: { isError: boolean; content: Array<{ text: string }> } };
      assert.equal(reply.result.isError, true);
      assert.match(reply.result.content[0]?.text ?? "", /"code":"actions\.input_invalid"/);
    } finally {
      await embedded.close();
    }

    const reopened = await openMolisWorkProjectCatalog({ homeDirectory: home });
    try {
      assert.equal(reopened.resolveRuntimeContext(host.runtimeContext).project?.project_id, projB.project_id);
    } finally {
      reopened.close();
    }

    // Resident gateway path must reject invalid binding_scope before opening any catalog.
    changeMcpClientCredential(home, "runtime:codex", "connect");
    let catalogOpens = 0;
    const req = Object.assign(new EventEmitter(), { headers: { "x-molis-work-client-proof": createMcpClientProof(home, "runtime:codex", home, "inst-1") }, method: "POST" });
    const chunks: Buffer[] = [];
    let statusCode = 0;
    const res = Object.assign(new EventEmitter(), {
      destroyed: false,
      headersSent: false,
      writeHead(code: number) { statusCode = code; this.headersSent = true; return this; },
      end(this: EventEmitter, chunk?: string | Buffer) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        this.emit("finish");
        return this;
      },
      setHeader() {},
      getHeader() {},
    });
    await serveRuntimeContext(req as never, res as never, {
      operation: "context.tool",
      home_id: actionGatewayHomeId(home),
      instance_id: "inst-1",
      call_id: "11111111-2222-4333-8444-555555555555",
      metadata: {
        homeDirectory: home,
        webBaseUrl: "http://127.0.0.1:4173",
        runtimeContext: host.runtimeContext,
        molisWorkSessionId: null,
        nativeRuntimeSessionId: "sess-b",
        hostWorkContextId: null,
        panelId: null,
      },
      protocol: context,
      tool: {
        name: "molis_work_v1_context_unbind",
        arguments: { project_id: projA.project_id, binding_scope: "workspace" },
      },
    }, {
      home, credentialHome: home,
      host: { instanceId: "inst-1", lifecycle: () => "running", permissions: {} } as never,
      withCatalog: async () => { catalogOpens += 1; throw new Error("should not open catalog"); },
      deletion: { isPanelAlive: () => false, releaseProject: async () => {} },
    });
    assert.equal(statusCode, 400);
    assert.equal(catalogOpens, 0);
    assert.match(Buffer.concat(chunks).toString("utf8"), /actions\.input_invalid/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("P2-27: context_host_missing directs users to Settings -> External AI Tools in en/zh/ja", () => {
  assert.throws(
    () => requireMcpRuntimeContextHost({ runtimeContextHost: null }),
    (error: unknown) =>
      error instanceof ActionError
      && error.code === "mcp.context_host_missing"
      && error.text_key === "workbench.mcp-access.error.context-host-missing"
      && !/\p{Script=Han}/u.test(error.message),
  );
  for (const lang of ["en", "zh", "ja"] as const) {
    const file = path.resolve(`apps/workbench/resources/locales/${lang}.json`);
    const dict = JSON.parse(fs.readFileSync(file, "utf8")) as { messages?: Record<string, string> } & Record<string, string>;
    const value = (dict.messages ?? dict)["workbench.mcp-access.error.context-host-missing"];
    assert.ok(typeof value === "string" && value.length > 10, `${lang} missing context-host-missing copy`);
  }
});

test("P2-27: MCP advertises tools.listChanged, emits notifications/tools/list_changed only after initialize, and captures launcher stderr", async () => {
  const init = await handleMcpMessage({
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26", capabilities: {} },
  }, {
    serverInfo: { name: "molis-work-mcp", version: "1.0.0" },
    tools: [],
    callTool: async () => "ok",
    formatToolError: () => "err",
  });
  assert.deepEqual((init?.result as { capabilities: { tools: unknown } }).capabilities.tools, { listChanged: true });

  const input = new PassThrough();
  const output = new PassThrough();
  const written: string[] = [];
  output.on("data", chunk => written.push(String(chunk)));
  let notify!: () => void;
  const serving = serveMcpStdio({
    input,
    output,
    onToolsChanged: fn => { notify = fn; },
    handleMessage: async message => message.method === "initialize"
      ? { jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "x", version: "1" } } }
      : { jsonrpc: "2.0", id: message.id, result: {} },
  });
  // Before initialize completes, tools/list_changed is suppressed.
  notify();
  input.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }) + "\n");
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setTimeout(resolve, 20));
  notify();
  await new Promise(resolve => setTimeout(resolve, 20));
  input.end();
  await serving;
  const lines = written.join("").trim().split("\n").map(line => JSON.parse(line) as { method?: string; id?: number });
  assert.equal(lines[0]?.id, 1);
  assert.deepEqual(lines.slice(1), [{ jsonrpc: "2.0", method: "notifications/tools/list_changed" }]);
  output.destroy();

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "molis-pr37-stderr-"));
  try {
    const launcher = path.join(dir, "fail.sh");
    fs.writeFileSync(launcher, "#!/bin/sh\necho 'launcher-boom-detail' >&2\nexit 1\n");
    fs.chmodSync(launcher, 0o755);
    const stderrLines: string[] = [];
    const valid = await validateMolisWorkMcpLauncher({
      runtime_id: "codex",
      launcher_path: launcher,
      home_directory: dir,
      plan_id: "stderr-test",
      onStderr: text => stderrLines.push(text),
    });
    assert.equal(valid, false);
    assert.match(stderrLines.join("\n"), /launcher-boom-detail/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P2-27: CLI reports structured ActionError for bad --json/--file and isolates service status under MOLIS_WORK_HOME", async () => {
  assert.throws(
    () => readCliJsonPayload(["--json", "{broken"]),
    (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid" && error.text_key === "common.error.invalid",
  );
  assert.throws(
    () => readCliJsonPayload(["--json"]),
    (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid" && error.text_key === "common.error.invalid",
  );
  assert.throws(
    () => readCliJsonPayload(["--file", "/definitely/missing/pr37.json"]),
    (error: unknown) => error instanceof ActionError && error.code === "actions.not_found" && error.text_key === "common.error.not-found",
  );
  assert.throws(
    () => readCliJsonPayload(["--json", "[]"]),
    (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid" && error.text_key === "common.error.invalid",
  );

  const errors: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => errors.push(args.join(" "));
  try {
    const code = await withCliText(
      (key, values) => `DICT:${key}${values ? `(${JSON.stringify(values)})` : ""}`,
      () => dispatchCli(["v1", "review-request"], {
        home: async () => 0,
        plugin: async () => 0,
        install: async () => 0,
        service: async () => 0,
        uninstall: async () => 0,
        v1: async () => { readCliJsonPayload(["--json", "{bad"]); return 0; },
      }),
    );
    assert.equal(code, 1);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!, /DICT:common\.error\.invalid/);
    assert.doesNotMatch(errors[0]!, /common\.error\.internal/);
  } finally {
    console.error = originalError;
  }

  const isolated = fs.mkdtempSync(path.join(os.tmpdir(), "molis-pr37-home-"));
  const isolatedHome = path.join(isolated, "work-home");
  const prevHome = process.env.MOLIS_WORK_HOME;
  process.env.MOLIS_WORK_HOME = isolatedHome;
  try {
    assert.equal(hostInstaller.webService().userHomeDirectory, path.resolve(isolated));
    const exitCode = await runLocalServiceCli(["service", "status", "--json"]);
    assert.equal(exitCode, 1);
  } finally {
    if (prevHome === undefined) delete process.env.MOLIS_WORK_HOME;
    else process.env.MOLIS_WORK_HOME = prevHome;
    fs.rmSync(isolated, { recursive: true, force: true });
  }
});

test("P2-29: CloudImCache keeps retracted messages intact when stale non-retracted copy arrives at same seq", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "molis-pr37-im-cache-"));
  try {
    withImCache(dir, cache => {
      cache.bind("proj-1", { id: "room-1", projectId: "remote-1", tenantId: "team-1", title: "Room", lastSequence: 1 });
      const base = {
        id: "m1",
        roomId: "room-1",
        sequence: 1,
        body: "secret text",
        clientId: "c1",
        threadId: null,
        authorUserId: "alice",
        authorDisplayName: "Alice",
        createdAt: 1_800_000_000,
        quoteId: null,
        sharedMessageId: null,
      };
      cache.save("room-1", [base], [], 1);
      cache.save("room-1", [{ ...base, body: "…", retractedAt: 1_800_000_010 }], [], 2);
      // Stale non-retracted copy at the same immutable sequence must never restore deleted text.
      cache.save("room-1", [base], [], 1);
      const stored = cache.message("room-1", "m1");
      assert.equal(stored?.body, "…");
      assert.equal(stored?.sequence, 1);
      assert.equal(stored?.retractedAt, 1_800_000_010);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
