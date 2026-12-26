import { fencedMaterialText, joinMaterialText, MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { roundPointers } from "./fixtures/round-parts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionError, WORK_EXECUTOR_ROLES, workExecutorRoleOf, type ActionCallContext, type ActionDefinition, type WorkExecutorRole, type WorkExecutorSessionState } from "@molis-ai/molis-work-contracts/platform/actions";
import { projectDirectoryActions, type ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { inspectActionCrossReferences, inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { codingManifest, codingRouteActions, codingRetryRequest } from "@molis-ai/molis-work-plugin-coding";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, homeAgentDefinitions, molisWorkHostProjectReference, ensureSystemAgentService, workspaceRefFor, recordProjectEnabledConsentAtHome, runningProjectPluginState } from "@molis-ai/molis-work-app-local-host";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { goalApplicationOf } from "./fixtures/goal-application.js";
import { pageText } from "./fixtures/page-text.js";
import { openCharacters } from "./fixtures/characters-store.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { roundsWithPicture } from "./fixtures/round-pictures.js";

// specs/archive/repository-anti-corruption PG-036 (C8-2): Coding takes on work from the Assistant as an executor of the work-executor
// protocol v1. Its six roles answer through the code its page runs, so a work handed over is a Coding session the page shows.

const roles = Object.fromEntries(codingManifest.actions!.flatMap(row => {
  const role = workExecutorRoleOf(row.action);
  return role ? [[role, row]] : [];
})) as Record<WorkExecutorRole, ActionDefinition>;
const find = (id: string) => codingRouteActions[id]!.definition;
const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
/** A Host whose project folders are the Home catalog's own, as the application's are; the catalog is read once the Host has it. */
function catalogHost(home: string) {
  const host: MolisWorkLocalHost = new MolisWorkLocalHost({ homeDirectory: home,
    workspacesFor: projectId => withCatalog({ homeDirectory: home }, catalog => catalog.listWorkspaceDirectory(projectId)),
    workspaceFor: projectId => withCatalog({ homeDirectory: home }, catalog => workspaceRefFor(catalog, projectId)),
    directoriesFor: projectId => withCatalog({ homeDirectory: home }, catalog => catalog.projectDirectories(projectId)) });
  const withCatalog = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  return { host, withCatalog };
}
/** Makes `path` the project's default directory, as the person does in the project's settings (`projects.directories.set_default@1`). */
async function setDefault(client: ReturnType<MolisWorkLocalHost["actionClient"]>, person: ActionCallContext, path: string): Promise<ProjectDirectories> {
  const { revision } = await client.invoke(person, projectDirectoryActions.get, {}) as ProjectDirectories;
  return await client.invoke(person, projectDirectoryActions.setDefault, { workspace_path: path, expected_revision: revision }) as ProjectDirectories;
}
type Session = { session_id: string; title: string; state: WorkExecutorSessionState; mode: string | null; runs: AgentRunView[]; runtime_session_id: string | null;
  recovery: { message: string } | null; for_caller: object | null; workspace_id?: string | null };

test("W5-01-CODING-70 Coding publishes the protocol's six roles once each, for the person only, and the SDK's checks pass", () => {
  assert.deepEqual(Object.keys(roles).sort(), [...WORK_EXECUTOR_ROLES].sort());
  for (const role of WORK_EXECUTOR_ROLES) {
    assert.equal(roles[role].capability_id, `coding.executor.${role}`);
    assert.deepEqual(roles[role].action.audiences, ["user"], `${role}: no Agent or MCP client reaches a role`);
    // The Host compares the owner itself; undeclared, each authority check of a running call blocks it on Coding's worker.
    assert.equal(roles[role].action.owner_only, true, `${role}: the Host answers who may call it`);
  }
  assert.deepEqual(inspectActionDeclarations(Object.values(roles), undefined), []);
  assert.deepEqual(inspectActionCrossReferences(codingManifest.actions!), []);
  assert.equal(roles["run.start"].action.scheduling, "concurrent", "a round may wait on its model for a digest first");
});

test("W5-01-CODING-71..76 the roles open, read and set a Coding session the page reads the same way", { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "coding-executor-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const project = await catalog.createProject({ display_name: "执行方", actor_id: "web-user" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("coding"), actor_id: "web-user" });
  catalog.close();
  // The person turned Coding on: its agreement to drive Git (vcs:run, batch 113 #2627) is recorded as their enable records it.
  await recordProjectEnabledConsentAtHome(home, project.project_id, [builtinPluginUuid("coding")]);
  await mkdir(join(home, "fixture"));
  const { host, withCatalog } = catalogHost(home);
  const owner: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read", "artifact:write", "storage:private"] };
  const client = host.actionClient(molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }));
  // The project's one folder is its output, a folder of its own named `fixture`.
  const folders = await setDefault(client, { ...owner, permissions: ["projects:settings"] }, join(home, "fixture"));
  const workspace = folders.directories.find(row => row.default)!;
  assert.equal(workspace.canonical_path, await realpath(join(home, "fixture")));
  const invoke = <Output>(role: WorkExecutorRole, input: unknown) => client.invoke(owner, roles[role], input) as Promise<Output>;
  const own = (session_id: string) => client.invoke(owner, find("coding.read-session"), { session_id }) as Promise<{ session: { title: string; untitled?: boolean }; configuration: unknown }>;
  const sessions = async () => ((await client.invoke(owner, find("coding.state"), {})) as { sessions: unknown[] }).sessions.length;
  try {
    // W5-01-CODING-71: found by their types under one provider; a client that is not the person sees none of them.
    const directory = (await client.discover(owner)).filter(row => workExecutorRoleOf(row.action));
    assert.deepEqual(directory.map(row => workExecutorRoleOf(row.action)).sort(), [...WORK_EXECUTOR_ROLES].sort());
    assert.ok(directory.every(row => row.provider.plugin_id === CODING && row.availability.available));
    const mcp = { ...owner, actor_id: "runtime:client", audience: "mcp" as const };
    assert.deepEqual((await client.discover(mcp)).filter(row => workExecutorRoleOf(row.action)), []);
    await assert.rejects(client.invoke(mcp, roles.state, {}), (error: { code?: string }) => ["actions.owner_mismatch", "actions.forbidden"].includes(error.code ?? ""));

    // W5-01-CODING-72: a mode needs a model to run with; refused before the session exists, so nothing is left behind.
    const before = await sessions();
    await assert.rejects(invoke("session.open", { title: "先选模型", mode: "plan" }), { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" });
    assert.equal(await sessions(), before);
    await seedConfiguredModels(home, undefined, undefined, withCatalog);

    // W5-01-CODING-73: the state names Coding's ways, the directory new rounds run in, and the project's directories.
    const state = await invoke<{ modes: { id: string; role_id: string }[]; default_mode: string; workspace_id: string | null; workspaces: unknown[]; mcp: unknown[] }>("state", {});
    assert.deepEqual(state.modes.map(mode => [mode.id, mode.role_id]), [["discuss", "reader"], ["plan", "planner"], ["edit", "writer"], ["execute", "builder"], ["review", "reviewer"]], "each way is one of Coding's roles");
    assert.equal(state.default_mode, "execute");
    assert.equal(state.workspace_id, workspace.workspace_id);
    assert.deepEqual(state.workspaces, [{ workspace_id: workspace.workspace_id, name: "fixture", path: workspace.canonical_path }]);
    assert.ok(Array.isArray(state.mcp));

    // W5-01-CODING-74: a session opened in a mode keeps the settings the page's own read shows; its next round runs with them.
    const planned = await invoke<{ session_id: string; runtime_session_id: string }>("session.open", { title: "", mode: "plan" });
    assert.ok(planned.runtime_session_id, "the session its rounds will run in is there from the start");
    const page = await own(planned.session_id);
    assert.equal(page.session.title, "");
    assert.equal(page.session.untitled, true);
    assert.deepEqual(page.configuration, { intent: "plan", provider_id: "", model_id: "", workspace_id: workspace.workspace_id });
    assert.deepEqual(await invoke<Session>("session.read", { session_id: planned.session_id }), { session_id: planned.session_id, title: "", state: "idle",
      mode: "plan", runs: [], runtime_session_id: planned.runtime_session_id, queued_inputs: [], recovery: null, for_caller: null, workspace_id: workspace.workspace_id });
    // Opened as one of its roles and in one of its folders it keeps both; a role and a mode, a role it has not, or a place that is not there open nothing.
    const built = await invoke<{ session_id: string }>("session.open", { title: "改按钮", role_id: "builder", workspace_id: workspace.workspace_id, done_when: "按钮是蓝色的" });
    assert.deepEqual((await own(built.session_id)).configuration, { intent: "execute", provider_id: "", model_id: "", workspace_id: workspace.workspace_id });
    const opened = await sessions();
    for (const [input, code] of [[{ mode: "plan", role_id: "planner" }, "actions.input_invalid"], [{ role_id: "writers" }, "coding.executor_mode_unknown"], [{ role_id: "builder", workspace_id: "elsewhere" }, "coding.executor_unprepared"]] as const)
      await assert.rejects(invoke("session.open", { title: "开不了", ...input }), { code });
    assert.equal(await sessions(), opened, "a place or role it has not is refused before anything exists, never replaced");
    const plain = await invoke<{ session_id: string }>("session.open", { title: "修复登录" });
    assert.equal((await own(plain.session_id)).session.title, "修复登录");
    assert.equal((await own(plain.session_id)).configuration, null, "no mode, nothing chosen: the page asks as it always does");
    assert.equal((await invoke<Session>("session.read", { session_id: plain.session_id })).mode, null);

    // W5-01-CODING-75: changing the mode keeps the rest of the session's settings, or starts from Coding's defaults.
    assert.deepEqual(await invoke("session.update", { session_id: planned.session_id, mode: "edit" }), { session_id: planned.session_id, mode: "edit" });
    assert.deepEqual((await own(planned.session_id)).configuration, { intent: "edit", provider_id: "", model_id: "", workspace_id: workspace.workspace_id });
    await invoke("session.update", { session_id: plain.session_id, mode: "review" });
    assert.deepEqual((await own(plain.session_id)).configuration, { intent: "review", provider_id: "", model_id: "", workspace_id: workspace.workspace_id });
    assert.equal((await invoke<Session>("session.read", { session_id: plain.session_id })).mode, "review");

    // W5-01-CODING-76: ways that need the page first, unknown sessions, and control before any round are refused.
    const count = await sessions();
    await assert.rejects(invoke("session.open", { title: "并行", mode: "parallel" }), (error: { code?: string }) => error.code === "coding.executor_mode_unknown");
    assert.equal(await sessions(), count);
    await assert.rejects(invoke("session.update", { session_id: plain.session_id, mode: "together" }), (error: { code?: string }) => error.code === "coding.executor_mode_unknown");
    assert.equal((await invoke<Session>("session.read", { session_id: plain.session_id })).mode, "review");
    await assert.rejects(invoke("session.read", { session_id: "missing" }), { code: "coding.session_unknown", text_key: "coding.error.session-missing" });
    await assert.rejects(invoke("run.control", { session_id: plain.session_id, run_id: "run-1", kind: "stop" }), { code: "coding.run_not_found", text_key: "coding.server.run-not-found" }, "it is a conversation of the runtime from the start, and has no such round");
  } finally {
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});

// The Host answers whether a role may run without asking Coding's worker. What it answers with is still what holds at that moment (C-09).
test("C-09 a role under way writes nothing once Coding loses its grant, leaves the project or its caller is withdrawn before the write, and later calls are refused", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "coding-executor-revoked-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const project = await catalog.createProject({ display_name: "执行方撤权", actor_id: "web-user" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: CODING, actor_id: "web-user" });
  catalog.close();
  await recordProjectEnabledConsentAtHome(home, project.project_id, [CODING]);
  const { host, withCatalog } = catalogHost(home);
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });
  const owner: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read", "artifact:write", "storage:private"] };
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const client = host.actionClient(reference);
  const titles = async () => ((await client.invoke(owner, find("coding.state"), {})) as { sessions: { title: string }[] }).sessions.map(session => session.title);
  const open = (caller: ActionCallContext, title: string) => client.invoke(caller, roles["session.open"], { title });
  /** The call is admitted first; `revoke` runs while the running role waits for the check before its write. */
  const interrupted = async (title: string, revoke: () => void | Promise<void>, more: Partial<ActionCallContext> = {}) => {
    let asked = 0, revoking: Promise<void> | undefined;
    const refused = await open({ ...owner, ...more, validate_authority: async () => { if (++asked === 2) await (revoking = Promise.resolve(revoke())); } }, title)
      .then(() => null, (error: { code?: string }) => error);
    assert.ok(revoking, `${title}: taken away while the role was running`);
    // Stopping a plugin ends its calls at once, so the refusal may come before the stop itself is done.
    await revoking;
    assert.ok(refused, `${title}: the role is refused`);
  };
  await open(owner, "留下的会话");

  await assert.rejects(open({ ...owner, actor_id: "someone-else" }, "别人的会话"), { code: "actions.owner_mismatch", text_key: "common.error.owner-only" });

  let current = true;
  await interrupted("换了账号", () => { current = false; }, { assert_authority_current: () => { if (!current) throw new ActionError("actions.forbidden", "signed out", { text_key: "common.error.forbidden" }); } });
  assert.deepEqual(await titles(), ["留下的会话"]);

  const permissions = host.permissions!.service;
  await interrupted("撤了授权", () => setServiceSwitch(permissions, CODING, project.project_id, "storage:private", false));
  await assert.rejects(open(owner, "撤权之后"), { code: "actions.plugin_permission" });
  await setServiceSwitch(permissions, CODING, project.project_id, "storage:private", true);
  assert.deepEqual(await titles(), ["留下的会话"]);

  /** As the product does: the project's plugin list is saved, then the running plugins follow it. */
  const enable = async (change: "addProjectPlugin" | "removeProjectPlugin") => {
    await withCatalog({ homeDirectory: home }, row => { row[change]({ project_id: project.project_id, plugin_id: CODING, actor_id: "web-user" }); });
    const state = await host.withProject(reference, runtime => runningProjectPluginState(runtime.store, project.project_id));
    assert.ok(state?.refreshEnablement);
    await state.refreshEnablement();
  };
  await interrupted("停用了插件", () => enable("removeProjectPlugin"));
  await assert.rejects(open(owner, "停用之后"), { code: "actions.plugin_disabled" });
  await enable("addProjectPlugin");
  assert.deepEqual(await titles(), ["留下的会话"]);
});

// Covers only the executor's default directory part of CHO-37; telling the two directories apart on the page, "back to the work
// directory", and real reads and writes in A with B untouched come with the input/output directories (batches 05②, 06, 07).
// The rule since 05②: where a panel browses is the page's own state, in no contract (SSC-05); rounds that name no folder run in the
// project's output (SSC-17). So a folder the person can look at — an input — never becomes where the Assistant's rounds run.
test("CHO-37 SSC-05 SSC-17 batch 12 item 1: a folder the person can browse does not move where the Assistant's rounds run; they run in the output", { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "coding-executor-dir-"));
  const browse = await mkdtemp(join(tmpdir(), "coding-executor-browse-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const project = await catalog.createProject({ display_name: "执行目录", actor_id: "web-user" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("coding"), actor_id: "web-user" });
  catalog.close();
  // The person turned Coding on: its agreement to drive Git (vcs:run, batch 113 #2627) is recorded as their enable records it.
  await recordProjectEnabledConsentAtHome(home, project.project_id, [builtinPluginUuid("coding")]);
  await mkdir(join(home, "output"));
  const { host, withCatalog } = catalogHost(home);
  const owner: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read", "artifact:write", "storage:private", "projects:settings"] };
  const client = host.actionClient(molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }));
  const invoke = <Output>(role: WorkExecutorRole, input: unknown) => client.invoke(owner, roles[role], input) as Promise<Output>;
  try {
    await seedConfiguredModels(home, undefined, undefined, withCatalog);
    const output = (await setDefault(client, owner, join(home, "output"))).directories.find(row => row.default)!;
    const { revision } = await client.invoke(owner, projectDirectoryActions.get, {}) as ProjectDirectories;
    const folders = await client.invoke(owner, projectDirectoryActions.add, { workspace_path: browse, expected_revision: revision }) as ProjectDirectories;
    const input = folders.directories.find(row => row.workspace_id !== output.workspace_id)!;
    assert.equal(input.default, false, "the other folder is one the person can look at, not the default directory");
    // SSC-05: no project setting says where a panel browses, so looking at the other folder cannot reach where rounds run.
    assert.deepEqual((await client.discover(owner)).filter(row => /browsing|workspaces\.list|settings\.workspaces/.test(row.capability_id)).map(row => row.capability_id), [],
      "the old browsing and folder-list settings are gone");
    const state = await invoke<{ workspace_id: string | null; workspaces: Array<{ workspace_id: string }> }>("state", {});
    assert.equal(state.workspace_id, output.workspace_id, "the Assistant is told rounds run in the output");
    assert.deepEqual(state.workspaces.map(row => row.workspace_id).sort(), [output.workspace_id, input.workspace_id].sort(), "both folders are the project's, listed");
    const opened = await invoke<{ session_id: string }>("session.open", { title: "", mode: "execute" });
    const own = await client.invoke(owner, find("coding.read-session"), { session_id: opened.session_id }) as { configuration: { workspace_id: string } | null };
    assert.equal(own.configuration?.workspace_id, output.workspace_id, "the round the Assistant starts runs in the output, not the folder the person can browse");
  } finally {
    await host.close();
    await rm(home, { recursive: true, force: true });
    await rm(browse, { recursive: true, force: true });
  }
});

function executorClient(f: Awaited<ReturnType<typeof codingProductHost>>) {
  const project = f.project.project_id;
  const owner: ActionCallContext = { actor_id: "web-user", project_id: project, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read", "artifact:write", "storage:private"] };
  const client = f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: project }));
  const invoke = <Output>(role: WorkExecutorRole, input: unknown) => client.invoke(owner, roles[role], input) as Promise<Output>;
  return { project, owner, client, invoke };
}

test("W5-01-CODING-77..81 a round the Assistant starts is the page's round: same settings, its supplement's receipt, its stop", { timeout: 90_000 }, async t => {
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const f = await codingProductHost(t, async () => { await held; return cogniaModelResponse("好的。"); });
  t.after(() => release());
  const { project, owner, client, invoke } = executorClient(f);
  const page = (sessionId: string) => f.call<{ session: { runtime_session_id: string | null }; configuration: unknown; runs: Array<{ ref: { run_id: string }; pictures?: unknown; frozen: { provider_id?: string; model_id: string } }> }>(project, `/api/plugins/${CODING}/sessions/${sessionId}`);

  // W5-01-CODING-77: with nothing chosen, the round runs with Coding's defaults on the person's default model, and keeps that nobody chose one.
  const { session_id } = await invoke<{ session_id: string }>("session.open", { title: "把登录改到新接口" });
  const { run_id } = await invoke<{ run_id: string }>("run.start", { session_id, task: "把登录改到新接口" });
  const deadline = Date.now() + 15_000;
  while (!f.requests.length) { assert.ok(Date.now() < deadline, "the round's first model request was sent"); await new Promise(resolve => setTimeout(resolve, 20)); }
  const shown = await page(session_id);
  assert.equal(shown.status, 200, JSON.stringify(shown.body));
  assert.deepEqual(shown.body.configuration, { intent: "execute", provider_id: "", model_id: "", workspace_id: f.workspaceId });
  assert.deepEqual(shown.body.runs.map(run => run.ref.run_id), [run_id], "the page shows the round the Assistant started");
  const { frozen } = shown.body.runs[0]!;
  assert.deepEqual([frozen.provider_id, frozen.model_id], [undefined, "fixture-model"], "no model was named: it ran on the one the person's settings give");

  // W5-01-CODING-78: a supplement answers with its receipt and nothing else of the page's answer; a stop is taken.
  const steered = await invoke<{ accepted: boolean; receipt?: Record<string, unknown> }>("run.control", { session_id, run_id, kind: "steer", text: "不要动数据库" });
  assert.equal(steered.accepted, true);
  assert.deepEqual(Object.keys(steered.receipt ?? {}).sort(), ["delivered", "input_id", "replayed"]);
  assert.deepEqual(await invoke("run.control", { session_id, run_id, kind: "stop" }), { accepted: true });
  release();

  // W5-01-CODING-79: the session the Assistant reads is the one the page reads: its runtime session, the round and its end.
  let read = await invoke<Session>("session.read", { session_id });
  for (const end = Date.now() + 15_000; read.runs[0]?.phase !== "stopped"; read = await invoke<Session>("session.read", { session_id })) {
    assert.ok(Date.now() < end, `the stopped round ends: ${read.runs[0]?.phase}`); await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.deepEqual([read.mode, read.state], ["execute", "ended"]);
  assert.equal(read.runtime_session_id, shown.body.session.runtime_session_id);
  assert.deepEqual(read.runs.map(run => run.ref.run_id), [run_id]);
  assert.equal(read.recovery, null);

  // W5-01-CODING-80 CHO-03: the round carries the session's own choices as the page's start sends them: its Skills (MCP tools and sources ride the same saved choices), and writer assignments
  // only for parallel writers, so a session set up for them on the page and switched to another way still starts.
  const chose = await invoke<{ session_id: string }>("session.open", { title: "按技能修改" });
  const { skills } = await client.invoke(owner, find("coding.state"), {}) as { skills: Array<{ ref: { skill_id: string } }> };
  await client.invoke(owner, find("coding.update-session"), { session_id: chose.session_id, skills: [skills.find(skill => skill.ref.skill_id === "coding-review-change")!.ref],
    configuration: { intent: "parallel", provider_id: "fixture", model_id: "fixture-model", workspace_id: f.workspaceId, writer_assignments: [{ worktree_id: "writer-1", task: "改登录" }] } });
  await invoke("session.update", { session_id: chose.session_id, mode: "edit" });
  const second = await invoke<{ run_id: string }>("run.start", { session_id: chose.session_id, task: "按技能修改登录" });
  let edited = await invoke<Session>("session.read", { session_id: chose.session_id });
  for (const end = Date.now() + 15_000; !["completed", "failed", "cancelled", "stopped"].includes(edited.runs[0]?.phase ?? ""); edited = await invoke<Session>("session.read", { session_id: chose.session_id })) {
    assert.ok(Date.now() < end, `the round ends: ${edited.runs[0]?.phase}`); await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.deepEqual(edited.runs.map(run => run.ref.run_id), [second.run_id]);
  assert.deepEqual(edited.runs[0]!.frozen.skills.map(skill => skill.ref.skill_id), ["coding-review-change"]);

  // W5-01-CODING-81: a start that is refused leaves the session as it was: nothing chosen, so the page still asks.
  const unread = await invoke<{ session_id: string }>("session.open", { title: "材料读不到" });
  await client.invoke(owner, find("coding.update-session"), { session_id: unread.session_id, materials: [{ ref: { subject: { kind: "note", id: "missing" }, pin: { mode: "current", read_revision: "picked" } }, title: "不存在的材料" }] });
  await assert.rejects(invoke("run.start", { session_id: unread.session_id, task: "按材料修改" }), (error: { code?: string; text_key?: string; text_args?: { title?: string } }) =>
    error.code === "agent.material_unreadable" && error.text_key === "workbench.agent-host.error.material-unreadable" && error.text_args?.title === "不存在的材料");
  const asked = await page(unread.session_id);
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  assert.equal(asked.body.configuration, null);

  // Stopping is a durable SDK settlement, not only a transient page projection.
  const system = ensureSystemAgentService(f.host, f.home), adapter = system.agentHost.adapter("prologue");
  assert.deepEqual(adapter.diagnostics?.().ledger_failures, []);
  // A picture of the person's page shows on Coding's own page and goes to nobody who handed Coding the work (S-round-pictures).
  const picture = roundsWithPicture(adapter);
  assert.deepEqual((await page(session_id)).body.runs.map(run => run.pictures), [[picture]]);
  assert.deepEqual((await invoke<Session>("session.read", { session_id })).runs.map(run => "pictures" in run), [false]);
  assert.ok(read.runtime_session_id);
  const stoppedRef = { session_id: read.runtime_session_id, run_id };
  const supplementRef = { session_id: read.runtime_session_id, input_id: String(steered.receipt!.input_id) };
  assert.equal((await adapter.inputs?.read?.(supplementRef))?.state, "queued", "the unread supplement returns to its owning queue");
  await f.host.close();
  const reopened = new MolisWorkLocalHost({ homeDirectory: f.home, completeText: null });
  try {
    const restoredSystem = ensureSystemAgentService(reopened, f.home, withMolisWorkProjectCatalog); await restoredSystem.ready;
    const restored = restoredSystem.agentHost.adapter("prologue");
    assert.equal((await restored.read(stoppedRef)).phase, "stopped");
    assert.equal((await restored.inputs?.read?.(supplementRef))?.state, "queued");
    assert.deepEqual(restored.diagnostics?.().ledger_failures, []);
  } finally { await reopened.close(); }
});

test("the session says where the whole conversation stands: a turn that ended while its helper works is not its end, and it goes on by itself, by what counts as done for the work it was opened for; a round the person starts there goes by their words alone", { timeout: 180_000 }, async t => {
  const held = Promise.withResolvers<void>(), told: string[] = [];
  t.after(() => held.resolve());
  const f = await codingProductHost(t, async request => {
    const said = JSON.stringify(request.messages);
    if (said.includes("FIND_THE_SOURCES") && !said.includes("PAINT_THE_BUTTON")) { await held.promise; return cogniaModelResponse("找到了。"); }
    told.push(said);
    if (told.length === 1) return cogniaScriptedResponse({ name: "board-open", input: { id: "button", title: "改按钮", onFailure: "block-for-human" } });
    return told.length === 2 ? cogniaScriptedResponse({ name: "delegate-work", input: { subagent: { instruction: "FIND_THE_SOURCES", idempotencyKey: "sources", background: true } } }) : cogniaModelResponse("等它找完。");
  }, { memoryExtractAside: true });
  const { invoke, client, owner } = executorClient(f), { session_id } = await invoke<{ session_id: string }>("session.open", { title: "改按钮", role_id: "builder", workspace_id: f.workspaceId, done_when: "BLUE_IS_DONE" });
  const read = () => invoke<Session>("session.read", { session_id }), state = async (wanted: WorkExecutorSessionState) => {
    for (const end = Date.now() + 60_000; ; await new Promise(resolve => setTimeout(resolve, 50))) { const now = await read(); if (now.state === wanted) return now; assert.ok(Date.now() < end, `${now.state} becomes ${wanted}`); }
  };
  assert.equal((await read()).state, "idle");
  const { run_id } = await invoke<{ run_id: string }>("run.start", { session_id, task: "PAINT_THE_BUTTON" });
  const waiting = await state("waiting");
  assert.deepEqual(waiting.runs.map(run => [run.ref.run_id, run.phase]), [[run_id, "completed"]]);
  const OVER = /Nothing is given under this name now/u;
  assert.match(told[0]!, /BLUE_IS_DONE/u, "each of its turns is told what counts as done");
  held.resolve();
  // Looked at without a pause: in no moment between its wait and the round it goes on in is it over.
  let ended = await read();
  for (const end = Date.now() + 60_000; ended.state !== "ended"; ended = await read()) assert.ok(Date.now() < end, ended.state);
  assert.deepEqual([ended.runs.length, told.at(-1)!.split("BLUE_IS_DONE").length, OVER.test(told.at(-1)!)], [2, 2, false], "what goes on from it goes by the same, told once");
  const input_id = randomUUID(), text = "PAINT_THE_BUTTON 标题也改", { plugin_install_id } = (await client.discover(owner)).find(view => view.capability_id === roles["run.start"].capability_id)!.provider;
  await client.invoke({ ...owner, original_input: { input_id, text, written_by: "person", occurred_at: new Date().toISOString(), install_id: plugin_install_id!, action: roles["run.start"] } }, roles["run.start"], { session_id, task: text });
  assert.equal((await state("ended")).runs.length, 3);
  assert.ok(told.at(-1)!.search(OVER) > told.at(-1)!.lastIndexOf("BLUE_IS_DONE"), "the person's own is told that it holds no more");
  await invoke("run.start", { session_id, task: "PAINT_THE_BUTTON 再深一点" });
  assert.equal((await state("ended")).runs.length, 4);
  assert.ok(told.at(-1)!.lastIndexOf("BLUE_IS_DONE") > told.at(-1)!.search(OVER), "called back, it holds again");
});

test("Coding receipts follow the delivered task, handover and queued supplement on the same role call", { timeout: 90_000 }, async t => {
  const material = { material_id: "work-handover", title: "📔 Evidence", ...fencedMaterialText({ source: "work-handover", last_reply: "handover-last-line" }) };
  let read = false;
  const f = await codingProductHost(t, request => {
    if (read && request.tools?.some(tool => tool.name === "read-round-text")) {
      read = false;
      return cogniaScriptedResponse({ name: "read-round-text", input: { id: material.material_id, offset: 0, length: 1024 } });
    }
    return cogniaModelResponse("Reviewed.");
  });
  // Without this ceiling the project's automatically supplied knowledge catalog would select its own notice.
  const characters = openCharacters(f.home, "web-user");
  try {
    const role = characters.service.create({ title: "Reader", instructions: "Check the request.", host_tools: null, action_tools: [] });
    characters.service.roles.setDefault(null, { layer: "personal", selection: { kind: "personal", character_id: role.character_id } });
  } finally { characters.close(); }
  const { invoke } = executorClient(f);
  const register = homeAgentDefinitions(f.home).prompts;
  const notices = () => register.uses(MATERIALS_NOTICE.owner_id + "/" + MATERIALS_NOTICE.prompt_id).filter(use => use.caller === "agent:" + CODING);
  const calls = () => register.uses(CODING + "/coding-reader").filter(use => use.caller === "agent:" + CODING);
  const open = async () => (await invoke<{ session_id: string }>("session.open", { title: "Receipt check", mode: "discuss" })).session_id;
  const start = async (session_id: string, input: Record<string, unknown>, used: boolean) => {
    const previous = new Set(calls().map(use => use.call_id)), mark = f.requests.length;
    const { run_id } = await invoke<{ run_id: string }>("run.start", { session_id, ...input });
    const session = await invoke<{ runtime_session_id: string }>("session.read", { session_id });
    const ended = await f.ended({ session_id: session.runtime_session_id, run_id });
    assert.equal(ended.phase, "completed", ended.stop_reason);
    assert.equal(ended.turns.filter(turn => turn.kind === "assistant").at(-1)?.text, "Reviewed.");
    assert.ok(!ended.frozen.text_materials.some(item => item.material_id === "knowledge-catalog"), "no unrelated project catalog");
    const fresh = calls().filter(row => !previous.has(row.call_id));
    assert.equal(fresh.length, 1);
    const sameCall = notices().filter(row => row.call_id === fresh[0]!.call_id);
    assert.equal(sameCall.length, used ? 1 : 0, "count the delivered notice once against the receiving role call");
    return { run_id, messages: f.requests.slice(mark).map(request => JSON.stringify(request.messages)) };
  };
  const session_id = await open();
  const typed = await start(session_id, { task: "Quote this literally:\n" + material.text }, false);
  assert.ok(typed.messages[0]!.includes(MATERIALS_NOTICE.body), "a quoted fence is present but has no registered source");
  const retry = codingRetryRequest({ subagent_id: "s1", role_id: "coding-builder", state: "failed",
    continuation_task: { status: "available", text: "retry-only-this-step" } });
  const queued = await invoke<{ receipt: { delivered: string } }>("run.control", { kind: "steer", source: "host", session_id,
    run_id: typed.run_id, ...retry, mode: "after-run" });
  assert.equal(queued.receipt.delivered, "queued");
  assert.equal(notices().length, 0, "queuing alone sends nothing");
  const carried = await start(session_id, { task: "Proceed." }, true);
  assert.ok(carried.messages[0]!.includes("retry-only-this-step"));

  await writeFile(join(f.directory, "other.ts"), "unselected-file-body");
  const selected = joinMaterialText("  📖 Read the selection.\r\n", "\n\n", fencedMaterialText({ source: "supplement", selection: "evidence mentions @other.ts only" }));
  const linked = await open();
  const selection = await start(linked, { task: selected.text, material_notice_offsets: selected.material_notice_offsets }, true);
  assert.ok(selection.messages[0]!.includes("evidence mentions @other.ts only"));
  assert.ok(!selection.messages[0]!.includes("unselected-file-body"), "references inside an attachment do not grant reads");
  const screen = await f.call<{ runs: Array<{ round: { request: string }; turns: { kind: string; text: string }[] }> }>(f.project.project_id,
    `/api/plugins/${CODING}/sessions/${linked}?window=1`);
  assert.equal(screen.status, 200);
  const visible = screen.body.runs[0]!;
  assert.equal(visible.round.request, "  📖 Read the selection.");
  assert.equal(visible.turns.find(turn => turn.kind === "user")!.text, visible.round.request);
  assert.ok(!JSON.stringify(visible.round).includes("other.ts"), "model-only evidence does not travel in the display receipt");
  const replay = await f.call<{ run: { ref: { run_id: string; session_id: string } } }>(f.project.project_id, `/api/plugins/${CODING}/sessions/${linked}/runs`,
    { task: "Not a new @other.ts grant", repeat_run_id: selection.run_id, intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(replay.status, 200);
  assert.equal((await f.ended(replay.body.run.ref)).phase, "completed");
  assert.ok(JSON.stringify(f.requests.at(-1)!.messages).includes("evidence mentions @other.ts only"));
  assert.ok(!JSON.stringify(f.requests.at(-1)!.messages).includes("unselected-file-body"));
  const beforeRefusal = f.requests.length, beforeUses = notices().length;
  const refused = await open();
  await assert.rejects(invoke("run.start", { session_id: refused, task: selected.text, material_notice_offsets: [0] }), { code: "agent.capability_unavailable" });
  await assert.rejects(invoke("run.start", { session_id: refused, task: "plain", material: { ...material, material_notice_offsets: [1] } }), { code: "agent.capability_unavailable" });
  assert.deepEqual((await invoke<Session>("session.read", { session_id: refused })).runs, [], "invalid evidence starts nothing");
  await assert.rejects(invoke("run.control", { kind: "steer", session_id, run_id: carried.run_id, source: "host", mode: "after-run", text: "plain", material_notice_offsets: [0] }), { code: "agent.capability_unavailable" });
  assert.equal((await invoke<{ queued_inputs?: unknown[] }>("session.read", { session_id })).queued_inputs?.length ?? 0, 0, "no invalid supplement is queued");
  assert.equal(f.requests.length, beforeRefusal);
  assert.equal(notices().length, beforeUses, "a rejected coordinate consumes neither a request nor a notice");
  // 62-4B-1a: what the person types is words, never read back for references (decision 91): an `@` is a pick the person chose, sent
  // as its exact reference, so an `@other.ts` typed in the words reads nothing.
  const manual = joinMaterialText("Read @other.ts 📖\n\n", fencedMaterialText({ source: "supplement", selection: "private note" }));
  const typedName = await start(await open(), { task: manual.text, material_notice_offsets: manual.material_notice_offsets }, true);
  assert.ok(!typedName.messages[0]!.includes("unselected-file-body"), "a typed @name reads no file");
  assert.equal(typedName.messages[0]!.split(MATERIALS_NOTICE.body).length, 2, "only the selection is evidenced");
  // A file picked with @ that is gone refuses the round before it starts, named by the platform as not found.
  const beforeAbsent = f.requests.length, absentSession = await open();
  const absent = await f.call<{ code: string; details: { failed_materials: Array<{ index: number; title: string; failure_kind: string }> } }>(f.project.project_id,
    `/api/plugins/${CODING}/sessions/${absentSession}/runs`, { task: "Check absent.ts", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model",
      materials: [{ ref: { subject: { kind: "workspace_file", id: `${f.workspaceId}:absent.ts` }, pin: { mode: "current", read_revision: "0".repeat(64) } }, title: "absent.ts", changed: "read-latest" }] });
  assert.equal(absent.status, 400, JSON.stringify(absent.body));
  assert.equal(absent.body.code, "agent.material_unreadable");
  assert.deepEqual(absent.body.details.failed_materials.map(item => [item.index, item.title, item.failure_kind]), [[0, "absent.ts", "not_found"]]);
  assert.equal(f.requests.length, beforeAbsent, "nothing is sent for a round refused before it starts");

  const unrequested = await start(await open(), { task: "Summarize the title.", material }, false);
  assert.ok(!unrequested.messages[0]!.includes("handover-last-line"));
  read = true;
  const separate = await open();
  const requested = await start(separate, { task: "Read the handover.", material }, true);
  assert.ok(!requested.messages[0]!.includes("handover-last-line"));
  assert.ok(requested.messages.at(-1)!.includes("handover-last-line"));
  assert.equal(requested.messages.at(-1)!.split(MATERIALS_NOTICE.body).length, 2, "a handover arrives with just its own fence");
  const beforeRedo = f.requests.length;
  for (const locale of ["zh", "en", "ja"] as const) {
    const refusal = await f.call<{ error: string; code: string; text_key: string }>(f.project.project_id, `/api/plugins/${CODING}/sessions/${separate}/runs`,
      { repeat_run_id: requested.run_id, auto_skills: false, intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" }, locale);
    assert.equal(refusal.status, 400);
    assert.deepEqual([refusal.body.code, refusal.body.text_key], ["coding.invalid", "coding.turn.redo-unavailable"]);
    assert.equal(refusal.body.error, pageText(locale, "coding")(refusal.body.text_key));
  }
  assert.equal(f.requests.length, beforeRedo, "a separate handover cannot be skipped or silently reused by run id");
});

test("Long Goal and earlier words reach the directory reader in full, counting a notice only after its page is read", { timeout: 90_000 }, async t => {
  const pages: Array<{ id: string; offset: number }> = [];
  const f = await codingProductHost(t, request => {
    // Several calls on this provider offer the same reader. Only the request holding this material may consume its page.
    const page = pages[0];
    if (!page || !request.tools?.some(tool => tool.name === "read-round-text")
      || !JSON.stringify(request.messages).includes(page.id)) return cogniaModelResponse("Done.");
    pages.shift();
    return cogniaScriptedResponse({ name: "read-round-text", input: { ...page, length: 1536 } });
  }, { plugins: [CODING, builtinPluginUuid("goals")], memoryExtractAside: true });
  const characters = openCharacters(f.home, "web-user");
  try {
    const role = characters.service.create({ title: "Reader", instructions: "Check the request.", host_tools: null, action_tools: [] });
    characters.service.roles.setDefault(null, { layer: "personal", selection: { kind: "personal", character_id: role.character_id } });
  } finally { characters.close(); }
  const { project, invoke } = executorClient(f);
  const register = homeAgentDefinitions(f.home).prompts;
  const calls = (key: string) => register.uses(key).filter(use => use.caller === "agent:" + CODING).map(use => use.call_id);
  const notices = () => calls(MATERIALS_NOTICE.owner_id + "/" + MATERIALS_NOTICE.prompt_id);
  const reader = () => calls(CODING + "/coding-reader");
  const open = async () => (await invoke<{ session_id: string }>("session.open", { title: "Long material", mode: "discuss" })).session_id;
  const path = (id: string) => `/api/plugins/${CODING}/sessions/${id}`;
  const run = async (session_id: string, task: string, options: { material_notice_offsets?: readonly number[]; read?: string } = {}) => {
    const { material_notice_offsets, read: materialId } = options;
    const previous = new Set(reader()), mark = f.requests.length;
    const { run_id } = await invoke<{ run_id: string }>("run.start", { session_id, task, ...(material_notice_offsets ? { material_notice_offsets } : {}) });
    const read = await invoke<{ runtime_session_id: string }>("session.read", { session_id });
    const ended = await f.ended({ session_id: read.runtime_session_id, run_id });
    assert.equal(ended.phase, "completed", ended.stop_reason);
    assert.ok(!ended.frozen.text_materials.some(item => item.material_id === "knowledge-catalog"));
    const messages = f.requests.slice(mark).filter(req => req.tools?.some(item => item.name === "read-round-text"))
      .map(req => JSON.stringify(req.messages)).filter(text => !materialId || text.includes(materialId));
    assert.ok(messages.length, "the receiving turn was sent with its range reader");
    if (materialId) {
      assert.equal(pages.length, 0, "the SDK offered every requested page");
      assert.ok(messages.length > 1, "the model received the result of reading this material");
    }
    const ids = reader().filter(id => !previous.has(id));
    assert.equal(ids.length, 1);
    return { run_id, messages, material: ended.frozen.text_materials, used: notices().filter(id => id === ids[0]).length };
  };
  const history = await open();
  const words = "甲".repeat(21_000) + "完整原件最后一句🌏";
  const prior = joinMaterialText(words, "\n\n", fencedMaterialText({ source: "supplement", selection: "historical-evidence-tail" }));
  const first = await run(history, prior.text, { material_notice_offsets: prior.material_notice_offsets });
  assert.equal(first.used, 0, "the first request offered only a pointer");
  const opening = async () => {
    const screen = await f.call<{ runs: AgentRunView[] }>(project, path(history) + "?window=8");
    assert.equal(screen.status, 200);
    const run = screen.body.runs.find(entry => entry.ref.run_id === first.run_id)!;
    const user = run.turns.filter(turn => turn.kind === "user" && !turn.steer);
    return user.map(turn => turn.text);
  };
  const beforeRestart = await opening();
  // What the round opened with is shortened; the person's words never are, and a later round still finds them (below).
  assert.deepEqual((await f.call(project, path(history) + "/compact", {})).body, { status: "compacted" });
  const before = f.providerRequests.length;
  await assert.rejects(invoke("run.start", { session_id: history, task: "plain", material_notice_offsets: [0] }), { code: "agent.capability_unavailable" });
  assert.equal(f.providerRequests.length, before, "a rejected input costs nothing");
  // Words too long for one reading travel as a pointer. A later round of the conversation still has it, and reads them whole.
  // The directories every round is given are pointers too; the words are the one that is none of them.
  const earlier = [...roundPointers(first.messages[0]!).keys()].find(id => !["capabilities", "readers", "methods"].includes(id));
  assert.ok(earlier);
  pages.push({ id: earlier, offset: 20_900 });
  const unrelated = await run(await open(), "Check a separate session");
  assert.equal(unrelated.used, 0);
  assert.deepEqual(pages, [{ id: earlier, offset: 20_900 }], "an unrelated reader cannot take the history request");
  const later = await run(history, "继续", { read: earlier });
  assert.ok(!later.messages[0]!.includes("完整原件最后一句"));
  assert.ok(later.messages.at(-1)!.includes("完整原件最后一句🌏") && later.messages.at(-1)!.includes("historical-evidence-tail"));
  assert.equal(later.used, 1, "the retrieved historical notice is counted for the later round");

  const outcome = "乙".repeat(21_000) + "目标最后一句🌲";
  const ref = molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: project });
  await f.host.withProject(ref, runtime => goalApplicationOf(runtime).goalEvents.createIntent({
    project_id: project, goal_id: "long-goal", title: "Test goal", outcome, why: "Review it", business_logic: "Check first",
    actor_id: "web-user", idempotency_key: "long-goal-request",
  }));
  const goal = await open();
  const preview = await f.call<{ digest: string; material: { text: string }; snapshot: { goal: { outcome: string } } }>(project, `/api/plugins/${CODING}/goals/long-goal`);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.snapshot.goal.outcome, outcome);
  const pick = await f.call<{ selected: { reference: { version_uuid: string }; material: { text: string } } }>(project, path(goal) + "/goal",
    { goal_id: "long-goal", expected_digest: preview.body.digest }, "zh", "PUT");
  assert.equal(pick.status, 200);
  const id = "coding-goal";
  const end = pick.body.selected.material.text.lastIndexOf("目标最后一句🌲");
  assert.ok(end > 21_000);
  pages.push({ id, offset: 0 }, { id, offset: end - 60 });
  const selected = await run(goal, "核对目标最后一句", { read: id });
  assert.ok(!selected.messages[0]!.includes("目标最后一句🌲") && !selected.messages[0]!.includes(MATERIALS_NOTICE.body));
  assert.ok(selected.messages[1]!.includes(MATERIALS_NOTICE.body));
  assert.ok(selected.messages.at(-1)!.includes("目标最后一句🌲"));
  assert.equal(selected.material.find(item => item.material_id === id)?.source_version_uuid, pick.body.selected.reference.version_uuid);
  assert.equal(selected.used, 1);
  await f.restart();
  const afterRestart = await opening();
  assert.deepEqual([beforeRestart.length, afterRestart.length], [1, 1]);
  assert.equal(beforeRestart[0], words);
  assert.equal(afterRestart[0], words);
});
