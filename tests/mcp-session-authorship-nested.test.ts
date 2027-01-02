import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
// R-KERNEL-OWNER-01: this refusal comes from session authorship in the Kernel; missing Runtime identity remains an MCP refusal.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createMolisWorkLocalHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { bindActionClient, defineWorkflowContentActions, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { workflowsActions as w } from "@molis-ai/molis-work-plugin-workflows";
import { MolisWorkServer } from "../apps/desktop/launchers/mcp/server.js";
import { grantGoalsMcp } from "./fixtures/goals-mcp-grants.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { WORKFLOWS_ACTION_PERMISSIONS } from "./fixtures/workflows-home.js";

/**
 * A wrapper action reaches other actions with the client's authority. The Session rule holds there too: a Runtime without a
 * stable Session cannot have the workflows plugin create session-authored content for it, any more than it can create it itself.
 */
const CLIENT = "runtime:codex";
const START = "molis_work_v1_action_workflows.runs.start";
const station = defineWorkflowContentActions({ id: "authored-notes", title: "署名笔记", icon: "note", create: true, receive: false, subject_kind: "authored_note",
  read_permissions: ["authored:read"], write_permissions: ["authored:write"] });

/** A project with a workflow whose first step creates content authored by a Session, and a plain second step; the client holds every grant the run needs. */
async function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-session-nested-"));
  const homeDirectory = join(directory, "home");
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
  const project = await catalog.createProject({ display_name: "署名", actor_id: "user" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("workflows"), actor_id: "user" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" });
  catalog.close();
  const host = createMolisWorkLocalHost({ homeDirectory, membersWithoutCatalog: "every shipped plugin" });
  t.after(async () => { await host.close(); rmSync(directory, { recursive: true, force: true }); });
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const authors: string[] = [];
  const create = { ...station.create!, action: { ...station.create!.action, authorship: "session" as const } };
  const sink: ActionDefinition<{ title: string }, { ok: true }> = { capability_id: "fixture.sink.write", operation: "command",
    action: { title: "收下", description: "收下交过来的标题", kind: "operation", effect: "local_write", scope: "project", audiences: ["user", "workflow", "mcp"], permissions: ["authored:write"],
      subject_kinds: ["authored_note"], input_schema: { type: "object", properties: { title: { type: "string", minLength: 1 } }, required: ["title"] },
      output_schema: { type: "object", properties: { ok: { const: true } }, required: ["ok"] } } };
  const definitions = [station.list, station.read, create, sink];
  await host.withProject(reference, () => {
    host.actionRegistry(reference).registerProvider({ provider: { provider_id: "fixture-authored-notes", title: "署名笔记", kind: "plugin", plugin_id: "1e693456-4eea-4a7e-a874-9d1da83a9fdf" },
      definitions, handlers: [
        { ...station.list, handle: () => [] },
        { ...station.read, handle: () => ({ title: "笔记", body: "正文" }) },
        { ...create, handle: (caller, input) => { authors.push(caller.audit_actor_id ?? caller.actor_id); return { subject: { kind: "authored_note", id: `note-${authors.length}` }, title: (input as { title: string }).title }; } },
        { ...sink, handle: () => ({ ok: true }) },
      ] });
  });
  const person = bindActionClient(host.actionClient(reference), () => ({ actor_id: "web-user", project_id: project.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const },
    permissions: [...WORKFLOWS_ACTION_PERMISSIONS, "authored:read", "authored:write"] }));
  const at = (action: { capability_id: string }) => ({ capability_id: action.capability_id, provider_id: "fixture-authored-notes" });
  const { workflow } = await person.invoke(w.create, { title: "署名笔记流程", steps: [
    { step_id: "step-note1", type: "ability", title: "写笔记", group: "署名笔记", action: at(create), input: { title: { value: "笔记" } } },
    { step_id: "step-sink1", type: "ability", title: "收下", group: "署名笔记", action: at(sink), input: { title: { step: "step-note1", path: "title" } } }] });
  // The station's actions are registered on this Host, which is bound to this Home: it serves the access settings the grants go through.
  const served = await serveTestHost(t, { home: homeDirectory, host });
  await grantGoalsMcp(served, project, CLIENT, [...definitions, w.start]);
  const server = (nativeRuntimeSessionId?: string) => new MolisWorkServer("runtime", { databasePath: project.database_path, projectId: project.project_id, webBaseUrl: "http://127.0.0.1:4173" },
    { homeDirectory, ...(nativeRuntimeSessionId ? { nativeRuntimeSessionId } : {}),
      runtimeContext: { runtime_id: "codex", stable_work_context_id: null, host_declares_stable: false } }, host);
  return { workflow, authors, server, person };
}

/** Starts the workflow as the client, and the run once nothing carries it on. */
async function started(f: Awaited<ReturnType<typeof fixture>>, mcp: MolisWorkServer) {
  const { run } = JSON.parse(await mcp.callTool(START, { id: f.workflow.workflow_id })) as { run: { run_id: string } };
  for (const end = Date.now() + 20_000; ; await new Promise(resolve => setTimeout(resolve, 25))) {
    const now = (await f.person.invoke(w.run, { id: run.run_id })).run;
    if (now.state !== "running" || Date.now() > end) return now;
  }
}

test("a workflow started by a Runtime without a stable Session is held at the step that creates session-authored content", async (t) => {
  const f = await fixture(t), mcp = f.server();
  try {
    const run = await started(f, mcp);
    assert.deepEqual([run.state, run.steps.map(step => step.state), run.steps[0]!.problem], ["held", ["failed", "queued"], { owner: "workbench", key: "workbench.kernel.error.session-required" }]);
    assert.deepEqual(f.authors, [], "the step's create never ran");
  } finally { await mcp.close(); }
});

test("with a stable Session the same workflow runs through and what its step created is the Session's", async (t) => {
  const f = await fixture(t), mcp = f.server("native-session");
  try {
    assert.equal((await started(f, mcp)).state, "done");
    assert.deepEqual(f.authors, [`${CLIENT}:native-session`]);
  } finally { await mcp.close(); }
});
