import "./fixtures/own-home.js";
import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { execFileSync } from "node:child_process";
import { symlinkSync } from "node:fs";
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { gitActions, writerId } from "@molis-ai/molis-work-plugin-git";
import type { CharacterContent } from "@molis-ai/molis-work-contracts/modules/characters";
import { projectDirectoryActions, type ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { agentHostCapabilities, type AgentRuntimeAdapter, type AgentSessionOwner, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ASSISTANT_STORE_NAME, AssistantStore, LocalProjectDatabase, characterRuns, composeAgentHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { storedDirectoryAccess, writeDirectoryAccess } from "../apps/local-host/dist/directory-access.js";
import { openHomeSqliteDatabase, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host/testing";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { callerPlugin, startPlugin, withReaderRole } from "./fixtures/plugin-callers.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { testWorktreePort } from "./fixtures/test-vcs.js";
import { gitHomeHost } from "./fixtures/git-home-host.js";

// S-directory-read-only (batch 113 D-10, SSC-15): a folder the person set read-only in its project is read and never written, by anyone.
// Git stages, commits, branches and pushes only in a read-write folder: a review is not even prepared in a read-only folder, and one prepared
// in a read-write folder is refused when it runs if the person set that folder read-only in between. A native Character, an Agent round and
// an Agent session start only in a read-write folder too, refused before anything is recorded or run; an Agent round may also run in a
// worktree the Host made of the default directory, and its record names that worktree.

/** What Git's staging, operation and read actions declare (batch 109-2): a caller holds them, and Git, not the caller, holds the review kinds. */
// What Git's actions name, vcs:run among them since batch 113 #2627: the caller holds them itself.
const GRANTS = ["artifact:read", "artifact:write", "storage:private", "workspace:read", "vcs:run"];
const READ_ONLY = { code: "projects.directory_read_only" };

/**
 * A Home whose project has two repositories, each with a changed file: `output` is the default directory, `input` a folder the person
 * linked and set read-only, the way the person sets them (`projects.directories.*`). Git reads and writes through the Home's platform
 * services (gitHomeHost); a caller plugin calls Git's actions as Coding would.
 */
async function openHost(t: TestContext) {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("this test sends nothing"); });
  const f = await gitHomeHost(t);
  const inputRepo = join(f.root, "input");
  await mkdir(inputRepo);
  await writeFile(join(inputRepo, "README.md"), "fixture\n");
  execFileSync("git", ["init", "-q", inputRepo]);
  gitIn(inputRepo, "add", "README.md");
  gitIn(inputRepo, "commit", "-q", "-m", "fixture");
  const repos: Record<string, string> = { output: f.repo, input: inputRepo };
  for (const repo of Object.values(repos)) await writeFile(join(repo, "README.md"), "changed\n");
  const person = f.host.actionClient(f.reference);
  const directories = () => person.invoke(f.person, projectDirectoryActions.get, {}) as Promise<ProjectDirectories>;
  const added = await person.invoke(f.person, projectDirectoryActions.add, { workspace_path: inputRepo, expected_revision: (await directories()).revision } as never) as ProjectDirectories;
  const inputId = added.directories.find(row => row.canonical_path === inputRepo)!.workspace_id;
  const setAccess = async (workspaceId: string, access: "read" | "read_write") => {
    const after = await person.invoke(f.person, projectDirectoryActions.setAccess, { workspace_id: workspaceId, access, expected_revision: (await directories()).revision } as never) as ProjectDirectories;
    assert.equal(after.directories.find(row => row.workspace_id === workspaceId)?.access, access, "the switch is read back as the person set it");
  };
  await setAccess(inputId, "read");
  const ids: Record<string, string> = { output: f.workspaceId, input: inputId };
  const store = new LocalProjectDatabase(join(f.root, "plugins.sqlite"));
  t.after(() => store.close());
  const plugin = callerPlugin("git-writer", Object.fromEntries(GRANTS.map(grant => [grant, false])));
  await startPlugin(f.host, f.reference, store, plugin, { grants: GRANTS, dependencies: f.host.client(f.reference) });
  const actions = plugin.actions(f.projectId);
  return {
    projectId: f.projectId, ids, actions, reviews: f.agent.agentHost.reviews,
    git: (name: string, ...args: string[]) => gitIn(repos[name]!, ...args),
    /** The person turns `name`'s 「只读 / 可读写」 switch. */
    setAccess: (name: string, access: "read" | "read_write") => setAccess(ids[name]!, access),
    /** What staging in `name` is prepared against: its changed file's diff, read in a read-only folder too. */
    async diff(name: string) {
      const diff = await actions.invoke(gitActions.inspect, { workspace_id: ids[name]!, kind: "diff", path: ["README.md"], side: "worktree" });
      assert.ok(diff.outcome === "diff", "the fixture repository reads, a read-only one too");
      return diff.revision;
    },
    /** What a Git operation in `name` is prepared against: its summary. */
    async summary(name: string) {
      const summary = await actions.invoke(gitActions.inspect, { workspace_id: ids[name]!, kind: "summary" });
      assert.ok(summary.outcome === "summary", "the fixture repository reads, a read-only one too");
      return summary.revision;
    },
  };
}
const gitIn = (repo: string, ...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
const stage = (workspace_id: string, revision: string, operation_id: string) => ({ workspace_id, files: [{ path: ["README.md"], revision }], action: "stage" as const, operation_id });
const commit = (workspace_id: string, revision: string, operation_id: string) => ({ workspace_id, operation_id, revision, operation: { action: "commit" as const, message: "from a read-only folder" } });

test("S-directory-read-only SSC-15 Git does not stage in a folder that is read-only: no review, nothing staged", { timeout: 60_000 }, async t => {
  const h = await openHost(t);
  await assert.rejects(h.actions.invoke(gitActions.prepareIndex, stage(h.ids.input!, await h.diff("input"), "stage-input")), READ_ONLY);
  assert.deepEqual(h.reviews.list(h.projectId), [], "no review was prepared");
  assert.equal(h.git("input", "show", ":README.md"), "fixture\n", "nothing is staged");
  // The same call in a read-write folder prepares its review: the refusal is the folder's switch, not the fixture.
  const staged = await h.actions.invoke(gitActions.prepareIndex, stage(h.ids.output!, await h.diff("output"), "stage-output"));
  assert.equal(h.reviews.receipt(staged.review_id)?.status, "pending");
});

test("S-directory-read-only SSC-15 Git does not commit in a folder that is read-only: no review, no commit", { timeout: 60_000 }, async t => {
  const h = await openHost(t);
  h.git("input", "add", "README.md");
  const head = h.git("input", "rev-parse", "HEAD");
  await assert.rejects(h.actions.invoke(gitActions.prepareOperation, commit(h.ids.input!, await h.summary("input"), "commit-input-1")), READ_ONLY);
  assert.deepEqual(h.reviews.list(h.projectId), [], "no review was prepared");
  assert.equal(h.git("input", "rev-parse", "HEAD"), head, "nothing is committed");
  h.git("output", "add", "README.md");
  for (const [name, value] of [["user.name", "Fixture"], ["user.email", "fixture@example.invalid"]]) h.git("output", "config", name!, value!);
  const prepared = await h.actions.invoke(gitActions.prepareOperation, commit(h.ids.output!, await h.summary("output"), "commit-output-1"));
  assert.equal(h.reviews.receipt(prepared.review_id)?.status, "pending");
});

test("S-directory-read-only SSC-15 a review prepared in a read-write folder is refused when it runs if the folder became read-only", { timeout: 60_000 }, async t => {
  const h = await openHost(t);
  await h.setAccess("input", "read_write");
  const staged = await h.actions.invoke(gitActions.prepareIndex, stage(h.ids.input!, await h.diff("input"), "stage-then-read-only"));
  const reviewed = h.reviews.get(staged.review_id)!;
  // The person sets the folder read-only; then they approve.
  await h.setAccess("input", "read");
  const receipt = await inAssistantPage("zh", () => h.reviews.respond({ review_id: staged.review_id, version: reviewed.reference.version, decision: "approve", actor_id: "web-user" }));
  assert.equal(receipt.status, "approved");
  assert.equal(receipt.effect_settled, false, "the approved staging did not run");
  assert.deepEqual([receipt.effect_error?.text, receipt.effect_error?.reason], [{ owner: "workbench", key: "workbench.prologue.error.not-run-reason" }, { owner: "workbench", key: "workbench.projects.error.directory-read-only" }]);
  assert.equal(h.git("input", "show", ":README.md"), "fixture\n", "nothing is staged");
});

/** Two folders of one project: `output` its default directory, `input` read-only; the folders as the Host reads them, access and revision too. */
async function twoFolders(t: TestContext, prefix: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folders = await Promise.all(["output", "input"].map(async name => {
    await mkdir(join(root, name));
    return { workspace_id: name, canonical_path: join(root, name), display_name: name, realpath_verified: true };
  }));
  const directories: ProjectDirectories = { project_id: "project", revision: "directories-1", source_links: [], instructions: { off: false, trusted: false },
    directories: [{ ...folders[0]!, access: "read_write", default: true, state: "ok" }, { ...folders[1]!, access: "read", default: false, state: "ok" }] };
  return { root, output: folders[0]!, input: folders[1]!, folders, directories };
}

test("S-directory-read-only SSC-15 a native Character does not start in a folder that is read-only: no run recorded, no process", async t => {
  const f = await twoFolders(t, "read-only-character-");
  const spawned: Array<{ readonly cwd: string }> = [];
  const ports = characterRuns({ home: f.root, actorId: "user", projectId: "project", workspaces: async () => f.folders,
    writable: async workspaceId => f.directories.directories.some(row => row.workspace_id === workspaceId && row.access === "read_write"),
    terminal: { panelId: id => `character-${id}`, open: async input => { spawned.push(input); } }, executable: () => "/known/codex" });
  const content: CharacterContent = { character_id: "c", title: "Fixer", instructions: "", host_tools: null,
    import_snapshot: { runtime_id: "codex", config_root: "/config", captured_at: "2026-11-08T00:00:00Z", rules: [], skills: [] } };
  await assert.rejects(ports.launch(content, { task: "改一下", workspace_id: "input", request_id: "a1a2b3d4-4333-4222-b555-987654321012" }),
    { ...READ_ONLY, details: { workspace_id: "input" } });
  assert.deepEqual([...spawned], [], "no process was started");
  assert.deepEqual(await ports.runs("c"), [], "no run was recorded");
  // The same launch in a read-write folder starts: the refusal is the folder's switch, not the fixture.
  const started = await ports.launch(content, { task: "改一下", workspace_id: "output", request_id: "b1a2b3d4-4333-4222-b555-987654321012" });
  assert.equal(started.run.status, "dispatched");
  assert.deepEqual(spawned.map(request => request.cwd), [f.output.canonical_path]);
});

/**
 * A Host with the Agent service in that project and a Runtime that records what reaches it, and a plugin that opens sessions and starts
 * rounds as a reader, both its own actions.
 */
async function openAgentHost(t: TestContext) {
  const f = await twoFolders(t, "read-only-agent-");
  const workspaceFor = () => f.output, workspacesFor = async () => f.folders, directoriesFor = () => structuredClone(f.directories);
  const host = new MolisWorkLocalHost({ completeText: null, workspacesFor, workspaceFor, directoriesFor });
  const reference = molisWorkHostProjectReference({ databasePath: join(f.root, "project.sqlite"), projectId: "project" });
  const composition = composeAgentHost({ prompts: declaredPrompts, localHost: host, workspaceFor, workspacesFor, directoriesFor });
  t.after(async () => { await composition.dispose(); await host.close(); });
  // The plugin is installed beside the project's own library, so the Host reads it among the project's installations (`projectPluginInstalls`)
  // and finds the worktrees made under its installation (batch 109-2: a Host worktree is an installation's derived directory of the default directory).
  const store = await host.withProject(reference, runtime => runtime.store);
  const sessions: unknown[] = [], starts: AgentStartRequest[] = [];
  let owner: AgentSessionOwner | undefined;
  const unused = async (): Promise<never> => { throw new Error("Not used by this fixture"); };
  const runtime: AgentRuntimeAdapter = {
    descriptor: { runtime_id: "fixture", display_name: "Fixture", provider_version: "1", capabilities: { ...emptyCapabilityMatrix(), "session.create": "supported", "run.start": "supported" } },
    async health() { return { ok: true, status: "ready", message: "ready" }; },
    async createSession(input) { sessions.push(Reflect.get(input, "directory")); return { runtime_id: "fixture", session_id: `session-${sessions.length}` }; },
    async readSession(session) { return { session, owner: owner!, title: "Fixture", runs: [], latest_run: null }; },
    async start(request) { starts.push(structuredClone(request)); throw new Error("the fixture records the round and runs nothing"); },
    read: unused, control: unused, readCommandOutput: unused, observe() { throw new Error("Not used by this fixture"); },
  };
  composition.agentHost.register(runtime);
  const plugin = withReaderRole(callerPlugin("read-only-agent", {}));
  await startPlugin(host, reference, store, plugin);
  const context = plugin.context("project");
  owner = { project_id: "project", plugin_id: plugin.id, install_id: context.install_id, actor_id: context.actor_id! };
  const at = (folder: { canonical_path: string }) => ({ canonical_path: folder.canonical_path, realpath_verified: true as const });
  return { ...f, actions: plugin.actions("project"), sessions, starts, at, installId: context.install_id };
}

test("S-directory-read-only SSC-15 an Agent session takes no folder: one named at creation never reaches the Runtime", { timeout: 60_000 }, async t => {
  const h = await openAgentHost(t);
  // Where a round works is accepted only when the round starts (next test); a session has no folder to get around that check with.
  for (const folder of [h.input, h.output]) await h.actions.invoke(agentHostCapabilities.createSession, ["fixture", { title: "带目录", directory: h.at(folder) } as never]);
  assert.deepEqual(h.sessions, [undefined, undefined], "the Runtime opened each session without any folder");
});

test("S-directory-read-only SSC-15 an Agent round does not run in a folder that is read-only; one in a read-write folder freezes where it works", { timeout: 60_000 }, async t => {
  const h = await openAgentHost(t);
  const session = await h.actions.invoke(agentHostCapabilities.createSession, ["fixture", { title: "在可读写目录里" }]);
  await assert.rejects(h.actions.invoke(agentHostCapabilities.startRun, ["fixture", { session, task: "改代码", role_id: "reader", directory: h.at(h.input) }]), READ_ONLY);
  assert.deepEqual([...h.starts], [], "the Runtime was not asked");
  // The same start in a read-write folder reaches the Runtime, with the folders it was read under frozen into the round (says where, not whether).
  await assert.rejects(h.actions.invoke(agentHostCapabilities.startRun, ["fixture", { session, task: "改代码", role_id: "reader", directory: h.at(h.output) }]), /runs nothing/u);
  assert.deepEqual(h.starts.map(request => request.role?.directories), [{ directories_revision: "directories-1", default: "output", read_write: ["output"], read: ["input"], execution: { kind: "folder", workspace_id: "output" } }]);
});

test("S-directory-read-only SSC-15 CODING-WORKTREE-01 CODING-WORKTREE-03 an Agent round runs in a worktree the Host made of the default directory and freezes that worktree as where it works; once it is gone the round is refused", { timeout: 60_000 }, async t => {
  const h = await openAgentHost(t);
  await writeFile(join(h.output.canonical_path, "README.md"), "fixture\n");
  execFileSync("git", ["init", "-q", h.output.canonical_path]);
  gitIn(h.output.canonical_path, "add", "README.md");
  gitIn(h.output.canonical_path, "commit", "-q", "-m", "fixture");
  // A plugin makes the worktree in its derived directory beside the default directory (batch 109-2); the Host finds it there for that installation.
  const worktrees = testWorktreePort(h.output.canonical_path, { install_key: h.installId }), made = await worktrees.create(writerId("worktree-use"));
  t.after(() => worktrees.vcs.close());
  const tree = { canonical_path: made.directory, realpath_verified: true as const };
  const session = await h.actions.invoke(agentHostCapabilities.createSession, ["fixture", { title: "在可读写目录里" }]);
  // The round runs in the worktree: the Runtime is given it, and the round's record says it ran there, by the worktree's id.
  await assert.rejects(h.actions.invoke(agentHostCapabilities.startRun, ["fixture", { session, task: "改代码", role_id: "reader", directory: tree }]), /runs nothing/u);
  assert.deepEqual(h.starts.map(request => [request.directory?.canonical_path, request.role?.directories?.execution]),
    [[tree.canonical_path, { kind: "worktree", worktree_id: made.worktree_id }]]);
  assert.equal(h.starts[0]!.role?.directories?.default, "output", "the project's default directory is still the default");
  // A read-only folder stays read-only, worktree or not.
  await assert.rejects(h.actions.invoke(agentHostCapabilities.startRun, ["fixture", { session, task: "改代码", role_id: "reader", directory: h.at(h.input) }]), READ_ONLY);
  // Integrated and removed, the worktree is no place to run: refused, never swapped for the default directory.
  gitIn(h.output.canonical_path, "worktree", "remove", "--force", tree.canonical_path);
  await assert.rejects(h.actions.invoke(agentHostCapabilities.startRun, ["fixture", { session, task: "改代码", role_id: "reader", directory: tree }]), { code: "agent.directory_unauthorized" });
  assert.equal(h.starts.length, 1, "the Runtime was asked once, for the worktree that was there");
});

test("P1-26: directory-access and AssistantStore canonicalize symlinked and trailing-slash Home paths to one UPS singleton", { timeout: 60_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ups-home-canon-")));
  // TestContext runs after hooks in registration order. Finish the active Host before releasing its database and files.
  const cleanup: Array<() => void | Promise<void>> = [];
  t.after(async () => {
    const failures: unknown[] = [];
    for (const close of cleanup.reverse()) {
      try { await close(); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, "Could not close the directory fixtures");
  });
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const standaloneReal = join(root, "standalone-real");
  const standaloneAlias = join(root, "standalone-alias");
  const hostReal = join(root, "host-real");
  const hostAlias = join(root, "host-alias");
  const repoDir = join(root, "repo");
  await mkdir(standaloneReal, { recursive: true });
  await mkdir(hostReal, { recursive: true });
  await mkdir(repoDir, { recursive: true });
  symlinkSync(standaloneReal, standaloneAlias);
  symlinkSync(hostReal, hostAlias);

  cleanup.push(() => {
    releaseHeldHomeSqlite(standaloneReal);
    releaseHeldHomeSqlite(hostReal);
  });

  // 1. Standalone AssistantStore instances opened via canonical vs symlink+trailing-slash paths share one UPS singleton and onRevoked chain.
  const dbA = openHomeSqliteDatabase(standaloneReal, ASSISTANT_STORE_NAME);
  const dbB = openHomeSqliteDatabase(`${standaloneAlias}/`, ASSISTANT_STORE_NAME);
  const storeA = new AssistantStore(dbA);
  cleanup.push(() => storeA.close());
  const storeB = new AssistantStore(dbB);
  cleanup.push(() => storeB.close());

  const holdStandalone = storeA.policies.hold(LOCAL_PERSON_ACTOR_ID, "demo.standalone");
  storeB.setActionEnabled(LOCAL_PERSON_ACTOR_ID, "demo.standalone", false);
  assert.equal(storeA.disabledActions(LOCAL_PERSON_ACTOR_ID).has("demo.standalone"), true, "standalone AssistantStore sees write through symlink alias without stale index");
  assert.throws(() => holdStandalone(), { code: "assistant.action_revoked" }, "standalone AssistantStore receives onRevoked across symlink alias");
  storeB.setActionEnabled(LOCAL_PERSON_ACTOR_ID, "demo.standalone", true);
  assert.throws(() => holdStandalone(), { code: "assistant.action_revoked" }, "re-enable never clears prior revocation fence");

  // 2. Active Host binds UPS on hostReal; directory-access & AssistantStore accessed via symlink+trailing-slash hit the exact active singleton.
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: `${hostAlias}/` });
  const project = await catalog.createProject({ display_name: "Canon Dir", actor_id: LOCAL_PERSON_ACTOR_ID });
  const added = catalog.changeDirectories({
    project_id: project.project_id,
    actor_id: LOCAL_PERSON_ACTOR_ID,
    change: { kind: "add", workspace_path: repoDir },
    expected_revision: catalog.projectDirectories(project.project_id).revision,
  });
  const workspaceId = added.directories.find(item => item.canonical_path === repoDir)!.workspace_id;
  catalog.close();

  const host = new MolisWorkLocalHost({ homeDirectory: hostReal, completeText: null });
  cleanup.push(() => host.close());
  const hostPermissions = host.permissions!.service;
  const revokedCaps: string[] = [];
  const stopRevoked = hostPermissions.onRevoked(event => revokedCaps.push(event.capability));
  cleanup.push(stopRevoked);

  const readAccessViaAlias = storedDirectoryAccess(`${hostAlias}/`);
  await writeDirectoryAccess(`${hostAlias}/`, { principal: { kind: "human", entry: "workbench" }, project_id: project.project_id }, project.project_id, workspaceId, "read_write");
  assert.equal(hostPermissions.directoryAccess(project.project_id, workspaceId), "read-write", "Host UPS singleton reflects read-write set via symlink alias");
  assert.equal(readAccessViaAlias(project.project_id, workspaceId), "read_write", "storedDirectoryAccess via symlink alias reads read-write from the same Host UPS singleton");
  await writeDirectoryAccess(`${hostAlias}/`, { principal: { kind: "human", entry: "workbench" }, project_id: project.project_id }, project.project_id, workspaceId, "read");
  assert.equal(hostPermissions.directoryAccess(project.project_id, workspaceId), "read-only", "Host UPS singleton immediately sees read-only switch via symlink alias");
  assert.equal(readAccessViaAlias(project.project_id, workspaceId), "read", "storedDirectoryAccess via symlink alias immediately reads read-only from the same Host UPS singleton");
  assert.ok(revokedCaps.includes(`dir:write:${workspaceId}`), "Host UPS singleton receives onRevoked when folder becomes read-only via symlink alias");

  // AssistantStore opened via hostAlias also shares the active Host UPS singleton.
  const hostStoreA = new AssistantStore(openHomeSqliteDatabase(hostReal, ASSISTANT_STORE_NAME));
  cleanup.push(() => hostStoreA.close());
  const hostStoreB = new AssistantStore(openHomeSqliteDatabase(`${hostAlias}/`, ASSISTANT_STORE_NAME));
  cleanup.push(() => hostStoreB.close());
  const holdActive = hostStoreB.policies.hold(LOCAL_PERSON_ACTOR_ID, "demo.active");
  hostStoreA.setActionEnabled(LOCAL_PERSON_ACTOR_ID, "demo.active", false);
  assert.equal(hostStoreB.disabledActions(LOCAL_PERSON_ACTOR_ID).has("demo.active"), true);
  assert.throws(() => holdActive(), { code: "assistant.action_revoked" }, "AssistantStore on symlink alias receives onRevoked from active Host UPS singleton");
});

// P2-4 (RCPT-365): restored from prologue-workspace-parent-tools.test.ts — a read-only role's mode and read-only directory posture refuse start-command and write with zero process spawn and zero review created.
test("RCPT-365, 3e-0b: a read-only role holding start-command and write in a writable directory is refused with zero process spawn and zero review created", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-readonly-role-cmd-"));
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const requests: { tools?: { name: string }[]; messages: { role: string; content: unknown }[] }[] = [];
  const probes = [
    { name: "start-command", input: { executable: "sh", argv: ["-c", "echo PARENT > started.txt"] } },
    { name: "write", input: { path: "written.txt", text: "PARENT WRITE\n" } },
  ];
  const ended = () => {
    const frames = [
      { type: "message_start", message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 20, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "好的。" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ];
    return new Response(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  };
  const modelEndpoint = await loopbackModel(t, async (_url, init) => {
    requests.push(JSON.parse(init.body));
    const probe = probes[requests.length - 1];
    return probe ? cogniaScriptedResponse(probe) : ended();
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b"] }) });
  const adapter = await createPrologueNodeAdapter({
    permissions: queue.permissions, boardPermission: sameProjectBoards,
    app: { appId: "70a89833-37c4-44a8-b376-35b33453a053", appVersion: "1.0.0" },
    storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only",
  });
  t.after(async () => { await adapter.close?.(); await rm(root, { recursive: true, force: true }); });
  const host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  host.register(adapter);
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
  const directory = { canonical_path: workspace, realpath_verified: true };
  const manifest = structuredClone(codingAgentManifest);
  const role = manifest.roles.find(one => one.role_id === "reader")!;
  assert.equal(role.execution, "read-only");
  role.host_tools = [...role.host_tools!, "start-command", "command-stop", "write"];
  const handle = await host.start(
    "prologue",
    { ...owner, session: await adapter.createSession({ ...owner, title: "Read-only fixture" }), directory, role_id: "reader", task: "Check command denial." },
    { manifest, prompts: codingPrompts, authorizedDirectories: [workspace] },
  );
  for (const deadline = Date.now() + 30_000; !["completed", "failed", "cancelled", "stopped"].includes((await adapter.read(handle.ref)).phase);) {
    assert.ok(Date.now() < deadline, "the round ends");
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  const view = await adapter.read(handle.ref);
  assert.equal(view.phase, "completed", JSON.stringify({ stop: view.stop_reason, error: (view as { error?: unknown }).error }));
  assert.ok(requests[0]!.tools!.some(tool => tool.name === "start-command"), "the fixture read-only role is offered start-command");
  const results = requests.slice(1, 3).map(request => JSON.stringify(request.messages.at(-1)?.content));
  // With subagent_workspaces removed in #4134, execution: "read-only" always runs in read-only mode on a read-only root:
  // non-diagnostic start-command is refused by the mode (AGENT_MODE_UNAVAILABLE) and write is refused by the directory (COMMAND_DENIED).
  assert.match(results[0]!, /(?:COMMAND_DENIED: .*may not run commands\.|AGENT_MODE_UNAVAILABLE: .*only runs named diagnostics)/u, results[0]);
  assert.match(results[1]!, /COMMAND_DENIED: .*may not change files\./u, results[1]);
  for (const name of ["started.txt", "written.txt"]) await assert.rejects(access(join(workspace, name)), { code: "ENOENT" }, name);
  assert.equal(queue.list("b").length, 0, "the refused operations never reach a person as something to approve");
});
