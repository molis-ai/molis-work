import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitActions, writerId } from "@molis-ai/molis-work-plugin-git";
import type { CharacterContent } from "@molis-ai/molis-work-contracts/modules/characters";
import type { PtySpawnRequest } from "@molis-ai/molis-work-contracts/services/runtime-host";
import { projectDirectoryActions, type ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { agentHostCapabilities, type AgentRuntimeAdapter, type AgentSessionOwner, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { LocalProjectDatabase, MolisWorkLocalHost, characterNativeExecution, composeAgentHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host";
import { callerPlugin, startPlugin, withReaderRole } from "./fixtures/plugin-callers.js";
import { testWorktreePort } from "./fixtures/test-vcs.js";
import { gitHomeHost } from "./fixtures/git-home-host.js";

// S-directory-read-only (batch 113 D-10, SSC-15): a folder the person set read-only in its project is read and never written, by anyone.
// Git stages, commits, branches and pushes only in a read-write folder: a review is not even prepared in a read-only folder, and one prepared
// in a read-write folder is refused when it runs if the person set that folder read-only in between. A native Character, an Agent round and
// an Agent session start only in a read-write folder too, refused before anything is recorded or run; an Agent round may also run in a
// worktree the Host made of the default directory, and its record names that worktree.

/** What Git's staging, operation and read actions declare (batch 109-2): a caller holds them, and Git, not the caller, holds the review kinds. */
const GRANTS = ["artifact:read", "artifact:write", "storage:private", "workspace:read"];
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
  const plugin = callerPlugin("git-writer", "project", Object.fromEntries(GRANTS.map(grant => [grant, false])),
    [gitActions.prepareIndex.capability_id, gitActions.prepareOperation.capability_id, gitActions.inspect.capability_id]);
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
const stage = (workspace_id: string, revision: string, operation_id: string) => ({ workspace_id, path: ["README.md"], action: "stage" as const, revision, operation_id });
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
  const receipt = await h.reviews.respond({ review_id: staged.review_id, version: reviewed.reference.version, decision: "approve", actor_id: "web-user" });
  assert.equal(receipt.status, "approved");
  assert.equal(receipt.effect_settled, false, "the approved staging did not run");
  assert.match(receipt.effect_error ?? "", /只读/u);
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
  const spawned: PtySpawnRequest[] = [];
  const ports = characterNativeExecution({ home: f.root, actorId: "user", projectId: "project", workspaces: async () => f.folders,
    writable: async workspaceId => f.directories.directories.some(row => row.workspace_id === workspaceId && row.access === "read_write"),
    spawn: request => { spawned.push(request); return { attached: false, started: true, replay: "" }; }, executable: () => "/known/codex" });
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
  const composition = composeAgentHost({ localHost: host, workspaceFor, workspacesFor, directoriesFor });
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
    async createSession(input) { sessions.push(input.directory); return { runtime_id: "fixture", session_id: `session-${sessions.length}` }; },
    async readSession(session) { return { session, owner: owner!, title: "Fixture", runs: [], latest_run: null }; },
    async start(request) { starts.push(structuredClone(request)); throw new Error("the fixture records the round and runs nothing"); },
    read: unused, control: unused, readCommandOutput: unused, observe() { throw new Error("Not used by this fixture"); },
  };
  composition.agentHost.register(runtime);
  const plugin = withReaderRole(callerPlugin("read-only-agent", "project", {}, [agentHostCapabilities.createSession.capability_id, agentHostCapabilities.startRun.capability_id]));
  await startPlugin(host, reference, store, plugin);
  const context = plugin.context("project");
  owner = { project_id: "project", plugin_id: plugin.id, install_id: context.install_id, actor_id: context.actor_id! };
  const at = (folder: { canonical_path: string }) => ({ canonical_path: folder.canonical_path, realpath_verified: true as const });
  return { ...f, actions: plugin.actions("project"), sessions, starts, at, installId: context.install_id };
}

test("S-directory-read-only SSC-15 an Agent session does not open in a folder that is read-only: the Runtime is not asked", { timeout: 60_000 }, async t => {
  const h = await openAgentHost(t);
  await assert.rejects(h.actions.invoke(agentHostCapabilities.createSession, ["fixture", { title: "在只读目录里", directory: h.at(h.input) }]), READ_ONLY);
  assert.deepEqual(h.sessions, [], "no session was opened");
  await h.actions.invoke(agentHostCapabilities.createSession, ["fixture", { title: "在可读写目录里", directory: h.at(h.output) }]);
  assert.deepEqual(h.sessions, [h.at(h.output)]);
});

test("S-directory-read-only SSC-15 an Agent round does not run in a folder that is read-only; one in a read-write folder freezes where it works", { timeout: 60_000 }, async t => {
  const h = await openAgentHost(t);
  const session = await h.actions.invoke(agentHostCapabilities.createSession, ["fixture", { title: "在可读写目录里", directory: h.at(h.output) }]);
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
  const session = await h.actions.invoke(agentHostCapabilities.createSession, ["fixture", { title: "在可读写目录里", directory: h.at(h.output) }]);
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
