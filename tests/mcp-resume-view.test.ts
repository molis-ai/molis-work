import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import {
  createMolisWorkLocalHost,
  LocalProjectDatabase,
  molisWorkHostProjectReference,
} from "@molis-ai/molis-work-app-local-host/testing";
import { objectLink } from "@molis-ai/molis-work-contracts/platform/actions";
import { MolisWorkServer } from "../apps/desktop/launchers/mcp/server.js";
import { goalsActions, goalsResumeSummary } from "@molis-ai/molis-work-plugin-goals";
import { projectGuidanceActions } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { serveTestHost, type TestHostServer } from "./fixtures/test-home.js";
import { GoalProjectApplication } from "./fixtures/goal-application.js";

type DirectoryItem = Parameters<typeof goalsResumeSummary>[0][number];
function directoryFor(entries: Array<[string, DirectoryItem["work_status"], boolean]>): DirectoryItem[] {
  return entries.map(([id, work_status, can_record], index) => ({
    goal_id: id,
    title: `目标 ${id}`,
    work_status,
    completion_effect: work_status === "completed",
    can_record,
    next_hint: work_status === "completed" ? "已完成，明确继续后开启新一轮" : "可记录",
    pending_decision_count: id === "attention" ? 1 : 0,
    blocking_concern_count: 0,
    updated_at: `2026-09-0${9 - (index % 8)}T00:00:00Z`,
  }));
}
const none = () => null;

// Batch 44 C7: the ordering MCP's `buildMcpResumeView` did is Goals' own resume summary now (`goals.resume.summary@1`).
// Decision 77: the host no longer hands a focus in; the summary's focus is always Goals' own pick.
test("C7 Goals' resume summary picks its own focus and leaves the directory it was given unchanged", () => {
  const directory = directoryFor([["active", "open", true], ["other", "open", true], ["host", "open", true]]);
  const before = structuredClone(directory);
  const summary = goalsResumeSummary(directory, none);
  assert.deepEqual(summary.focus?.subject, { kind: "goal", id: "active" });
  assert.deepEqual(summary.focus?.open, { surface: builtinPluginUuid("goals"), id: "active" });
  assert.deepEqual(directory, before, "building the summary does not change the directory");
});

test("C7 Goals' resume summary keeps the recovery order and leaves completed Goals out of what comes next", () => {
  const directory = directoryFor([
    ["done", "completed", true], ["blocked", "open", true],
    ["waiting", "open", true], ["ready-b", "open", true],
    ["ready-a", "open", true], ["recorded", "open", true],
    ["attention", "open", true], ["active", "open", true],
  ]);
  const summary = goalsResumeSummary(directory, none);
  assert.equal(summary.focus?.subject.id, "attention");
  assert.equal(summary.focus?.status_label, "In progress");
  assert.equal(summary.next.some(item => item.subject.id === "done"), false);
  assert.ok(summary.next.length <= 5);
  assert.equal(summary.progress?.total, directory.length);
  assert.equal(summary.progress?.done, 1);
  assert.ok(summary.progress?.items.some(item => item.id === "done" && item.status === "completed"));
  assert.deepEqual(goalsResumeSummary([], none), {
    title: "Goals", focus: null, next: [], progress: { total: 0, done: 0, items: [], next_cursor: null },
  });
});

// Decision 77: the host hands no focus to the context; the Goals section shows Goals' own pick, with no `source`.
test("context_resolve shows Goals' own pick as the focus and writes no Session", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-02-focus-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: directory });
  let store: LocalProjectDatabase | undefined;
  let runtime: MolisWorkServer | undefined;
  let served: TestHostServer | undefined;
  let host: ReturnType<typeof createMolisWorkLocalHost> | undefined;
  try {
    const project = await catalog.createProject({ display_name: "Host 焦点恢复", actor_id: "focus-user" });
    catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "focus-user" });
    store = new LocalProjectDatabase(project.database_path);
    let tick = Date.parse("2026-09-10T00:00:00.000Z");
    const app = new GoalProjectApplication(store, () => new Date(tick++));
    app.projectOpened(project.project_id); // S8b: a new project's board is made by Goals when the project is first opened, as the Host does
    const create = (goal_id: string, title: string) => app.goalEvents.createIntent({
      project_id: project.project_id, goal_id, title, actor_id: "focus-user", actor_kind: "user",
      idempotency_key: `focus-create-${goal_id}`, source_kind: "web",
    });
    create("FOCUS-EARLIER", "先建的目标");
    create("FOCUS-LATEST", "最近的目标");
    const runtimeHost = {
      homeDirectory: directory,
      runtimeContext: { runtime_id: "codex", stable_work_context_id: "focus-session", host_declares_stable: true },
    };
    catalog.bindRuntimeContext({
      context: runtimeHost.runtimeContext, project_id: project.project_id,
      actor_id: "focus-user",
    });
    catalog.close();
    host = createMolisWorkLocalHost({ homeDirectory: directory });
    const connection = {
      databasePath: project.database_path, projectId: project.project_id,
      webBaseUrl: "http://127.0.0.1:4173",
    };
    runtime = new MolisWorkServer("runtime", connection, runtimeHost, host);
    // The MCP server binds this Host to the Home, so this Host serves the access settings the grants go through.
    served = await serveTestHost(null, { home: directory, host });
    const views = await host.inspectActions({ actor_id: "runtime:codex", audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:codex" }, project_id: project.project_id, permissions: [] }, molisWorkHostProjectReference(connection));
    const viewOf = (definition: { capability_id: string }) => views.find(view => view.capability_id === definition.capability_id)!;
    await served.grant("runtime:codex", project.project_id, [projectGuidanceActions.read, goalsActions.list].map(viewOf));
    // BLIND-14 (User 12-06): turning on the space switch (`client:use`) defaults reads open; turn off resumeSummary explicitly to verify C7.
    await served.revoke("runtime:codex", project.project_id, [viewOf(goalsActions.resumeSummary)]);
    const resolve = async () => JSON.parse(await runtime!.callTool("molis_work_v1_context_resolve", {}));
    const goals = (value: { resume: { sections: Array<{ plugin_id: string; focus: { subject: { id: string }; url: string } }> } }) =>
      value.resume.sections.find(section => section.plugin_id === "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891")!;
    let result = await resolve();
    assert.deepEqual(result.resume, { sections: [] }, "C7: a resume summary the Runtime was not granted is not in its directory, so nothing is summarised");
    assert.equal(Object.hasOwn(result.connection, "goal_url_template"), false, "C7: no Goal address template; each item carries its own address");
    await served.grant("runtime:codex", project.project_id, [viewOf(goalsActions.resumeSummary)]);
    result = await resolve();
    assert.equal(goals(result).focus.subject.id, "FOCUS-LATEST", "the focus is Goals' own pick: the newest open Goal");
    assert.equal(Object.hasOwn(goals(result).focus, "source"), false, "decision 77: no host focus, so no source to tell apart");
    assert.equal(goals(result).focus.url, new URL(objectLink(project.project_id, { surface: builtinPluginUuid("goals"), id: "FOCUS-LATEST", title: "最近的目标" }), connection.webBaseUrl).toString());
    // Sessions are retired (BL-177): the context no longer reads or reports a Session.
    assert.equal(Object.hasOwn(result, "session_registry"), false);
    await runtime.close();
    await served.close();
    await host?.close();
    host = createMolisWorkLocalHost({ homeDirectory: directory });
    runtime = new MolisWorkServer("runtime", connection, runtimeHost, host);
    result = await resolve();
    assert.equal(goals(result).focus.subject.id, "FOCUS-LATEST", "a restarted Host gives the same pick");
    assert.equal(existsSync(join(directory, "sessions")), false, "resolving context records no Session: nothing opens the retired store");
  } finally {
    await runtime?.close();
    await served?.close();
    await host?.close();
    store?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
