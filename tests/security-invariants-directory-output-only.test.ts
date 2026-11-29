import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitActions, writerId } from "@molis-ai/molis-work-plugin-git";
import type { CharacterContent } from "@molis-ai/molis-work-contracts/modules/characters";
import { projectDirectoryActions, type ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { agentHostCapabilities, type AgentRuntimeAdapter, type AgentSessionOwner, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { LocalProjectDatabase, MolisWorkLocalHost, characterNativeExecution, composeAgentHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host";
import { callerPlugin, startPlugin, withReaderRole } from "./fixtures/plugin-callers.js";
import { testWorktreePort } from "./fixtures/test-vcs.js";
import { gitHomeHost } from "./fixtures/git-home-host.js";

// S-directory-output-only (specs/shared-sources-and-surfaces §3, SSC-15, user 2026-11-08): a folder that is only an input of its project is
// read and never written, by anyone. Git stages, commits, branches and pushes only in the project's output: a review is not even prepared
// in an input-only folder, and one prepared in the output is refused when it runs if that folder stopped being the output in between.
// A native Character, an Agent round and an Agent session start only in the output too, refused before anything is recorded or run;
// an Agent round may also run in a worktree the Host made of the output, and its record names that worktree.

/** What Git's staging, operation and read actions declare (batch 109-2): a caller holds them, and Git, not the caller, holds the review kinds. */
const GRANTS = ["artifact:read", "artifact:write", "storage:private", "workspace:read"];
const INPUT_ONLY = { code: "projects.directory_input_only" };

/**
 * A Home whose project has two repositories, each with a changed file: `output` is the output, `input` only an input, set the way the
 * person sets them (`projects.directories.*`). Git reads and writes through the Home's platform services (gitHomeHost); a caller plugin
 * calls Git's actions as Coding would.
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
  const added = await person.invoke(f.person, projectDirectoryActions.addInput, { workspace_path: inputRepo, expected_revision: (await directories()).revision } as never) as ProjectDirectories;
  const inputId = added.directories.find(row => row.canonical_path === inputRepo)!.workspace_id;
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
    /**
     * The person makes the input the output; the former output stays in the project as an input only, under its own folder id. It is made an
     * input as well first: an output that is nothing else leaves the project when another becomes the output, and adding it back is another
     * folder (a review names its folder by id since batch 109-2, so that one would be refused as gone, not as only an input).
     */
    async swapOutput() {
      await person.invoke(f.person, projectDirectoryActions.addInput, { workspace_path: f.repo, expected_revision: (await directories()).revision } as never);
      await person.invoke(f.person, projectDirectoryActions.setOutput, { workspace_id: inputId, expected_revision: (await directories()).revision });
      const now = await directories();
      assert.deepEqual(now.directories.find(row => row.canonical_path === f.repo)?.roles, ["input"], "the former output is only an input");
    },
    /** What staging in `name` is prepared against: its changed file's diff, read in an input-only folder too. */
    async diff(name: string) {
      const diff = await actions.invoke(gitActions.inspect, { workspace_id: ids[name]!, kind: "diff", path: ["README.md"], side: "worktree" });
      assert.ok(diff.outcome === "diff", "the fixture repository reads, an input-only one too");
      return diff.revision;
    },
    /** What a Git operation in `name` is prepared against: its summary. */
    async summary(name: string) {
      const summary = await actions.invoke(gitActions.inspect, { workspace_id: ids[name]!, kind: "summary" });
      assert.ok(summary.outcome === "summary", "the fixture repository reads, an input-only one too");
      return summary.revision;
    },
  };
}
const gitIn = (repo: string, ...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
const stage = (workspace_id: string, revision: string, operation_id: string) => ({ workspace_id, path: ["README.md"], action: "stage" as const, revision, operation_id });
const commit = (workspace_id: string, revision: string, operation_id: string) => ({ workspace_id, operation_id, revision, operation: { action: "commit" as const, message: "from an input" } });

test("S-directory-output-only SSC-15 Git does not stage in a folder that is only an input: no review, nothing staged", { timeout: 60_000 }, async t => {
  const h = await openHost(t);
  await assert.rejects(h.actions.invoke(gitActions.prepareIndex, stage(h.ids.input!, await h.diff("input"), "stage-input")), INPUT_ONLY);
  assert.deepEqual(h.reviews.list(h.projectId), [], "no review was prepared");
  assert.equal(h.git("input", "show", ":README.md"), "fixture\n", "nothing is staged");
  // The same call in the output prepares its review: the refusal is the folder's role, not the fixture.
  const staged = await h.actions.invoke(gitActions.prepareIndex, stage(h.ids.output!, await h.diff("output"), "stage-output"));
  assert.equal(h.reviews.receipt(staged.review_id)?.status, "pending");
});

test("S-directory-output-only SSC-15 Git does not commit in a folder that is only an input: no review, no commit", { timeout: 60_000 }, async t => {
  const h = await openHost(t);
  h.git("input", "add", "README.md");
  const head = h.git("input", "rev-parse", "HEAD");
  await assert.rejects(h.actions.invoke(gitActions.prepareOperation, commit(h.ids.input!, await h.summary("input"), "commit-input-1")), INPUT_ONLY);
  assert.deepEqual(h.reviews.list(h.projectId), [], "no review was prepared");
  assert.equal(h.git("input", "rev-parse", "HEAD"), head, "nothing is committed");
  h.git("output", "add", "README.md");
  const prepared = await h.actions.invoke(gitActions.prepareOperation, commit(h.ids.output!, await h.summary("output"), "commit-output-1"));
  assert.equal(h.reviews.receipt(prepared.review_id)?.status, "pending");
});

test("S-directory-output-only SSC-15 a review prepared in the output is refused when it runs if the folder became only an input", { timeout: 60_000 }, async t => {
  const h = await openHost(t);
  const staged = await h.actions.invoke(gitActions.prepareIndex, stage(h.ids.output!, await h.diff("output"), "stage-then-input"));
  const reviewed = h.reviews.get(staged.review_id)!;
  // The person makes the other folder the output; this one stays in the project as an input only. Then they approve.
  await h.swapOutput();
  const receipt = await h.reviews.respond({ review_id: staged.review_id, version: reviewed.reference.version, decision: "approve", actor_id: "web-user" });
  assert.equal(receipt.status, "approved");
  assert.equal(receipt.effect_settled, false, "the approved staging did not run");
  assert.match(receipt.effect_error ?? "", /只作输入/u);
  assert.equal(h.git("output", "show", ":README.md"), "fixture\n", "nothing is staged");
});

/** Two folders of one project: `output` its output, `input` only an input; the folders as the Host reads them, roles and revision too. */
async function twoFolders(t: TestContext, prefix: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folders = await Promise.all(["output", "input"].map(async name => {
    await mkdir(join(root, name));
    return { workspace_id: name, canonical_path: join(root, name), display_name: name, realpath_verified: true };
  }));
  const directories: ProjectDirectories = { project_id: "project", revision: "directories-1", source_links: [], instructions: { off: false, trusted: false },
    directories: [{ ...folders[0]!, roles: ["output"], state: "ok" }, { ...folders[1]!, roles: ["input"], state: "ok" }] };
  return { root, output: folders[0]!, input: folders[1]!, folders, directories };
}

test("S-directory-output-only SSC-15 a native Character does not start in a folder that is only an input: no run recorded, no process", async t => {
  const f = await twoFolders(t, "output-only-character-");
  const spawned: Array<{ cwd?: string }> = [];
  const ports = characterNativeExecution({ home: f.root, actorId: "user", projectId: "project", workspaces: async () => f.folders, output: async () => f.output,
    spawn: request => { spawned.push(request); return { attached: false, started: true, replay: "" }; }, executable: () => "/known/codex" });
  const content: CharacterContent = { character_id: "c", title: "Fixer", instructions: "", host_tools: null, source: { owner_actor_id: "user", draft_revision: 1 },
    import_snapshot: { runtime_id: "codex", config_root: "/config", captured_at: "2026-11-08T00:00:00Z", rules: [], skills: [] } };
  const reference = { artifact_id: "character:project:c", version: 1 };
  await assert.rejects(ports.launch(content, reference, { task: "改一下", workspace_id: "input", request_id: "a1a2b3d4-4333-4222-b555-987654321012" }),
    { ...INPUT_ONLY, details: { workspace_id: "input" } });
  assert.deepEqual(spawned, [], "no process was started");
  assert.deepEqual(await ports.runs("c"), [], "no run was recorded");
  // The same launch in the output starts: the refusal is the folder's role, not the fixture.
  const started = await ports.launch(content, reference, { task: "改一下", workspace_id: "output", request_id: "b1a2b3d4-4333-4222-b555-987654321012" });
  assert.equal(started.run.status, "dispatched");
  assert.deepEqual(spawned.map(request => request.cwd), [f.output.canonical_path]);
});

/**
 * A Host with the Agent service in that project and a Runtime that records what reaches it, and a plugin that opens sessions and starts
 * rounds as a reader, both its own actions.
 */
async function openAgentHost(t: TestContext) {
  const f = await twoFolders(t, "output-only-agent-");
  const workspaceFor = () => f.output, workspacesFor = async () => f.folders, directoriesFor = () => structuredClone(f.directories);
  const host = new MolisWorkLocalHost({ completeText: null, workspacesFor, workspaceFor, directoriesFor });
  const reference = molisWorkHostProjectReference({ databasePath: join(f.root, "project.sqlite"), projectId: "project" });
  const composition = composeAgentHost({ localHost: host, workspaceFor, workspacesFor, directoriesFor });
  t.after(async () => { await composition.dispose(); await host.close(); });
  // The plugin is installed beside the project's own library, so the Host reads it among the project's installations (`projectPluginInstalls`)
  // and finds the worktrees made under its installation (batch 109-2: a Host worktree is an installation's derived directory of the output).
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
  const plugin = withReaderRole(callerPlugin("output-only-agent", "project", {}, [agentHostCapabilities.createSession.capability_id, agentHostCapabilities.startRun.capability_id]));
  await startPlugin(host, reference, store, plugin);
  const context = plugin.context("project");
  owner = { project_id: "project", plugin_id: plugin.id, install_id: context.install_id, actor_id: context.actor_id! };
  const at = (folder: { canonical_path: string }) => ({ canonical_path: folder.canonical_path, realpath_verified: true as const });
  return { ...f, actions: plugin.actions("project"), sessions, starts, at, installId: context.install_id };
}

test("S-directory-output-only SSC-15 an Agent session does not open in a folder that is only an input: the Runtime is not asked", { timeout: 60_000 }, async t => {
  const h = await openAgentHost(t);
  await assert.rejects(h.actions.invoke(agentHostCapabilities.createSession, ["fixture", { title: "在输入目录里", directory: h.at(h.input) }]), INPUT_ONLY);
  assert.deepEqual(h.sessions, [], "no session was opened");
  await h.actions.invoke(agentHostCapabilities.createSession, ["fixture", { title: "在输出目录里", directory: h.at(h.output) }]);
  assert.deepEqual(h.sessions, [h.at(h.output)]);
});

test("S-directory-output-only SSC-15 an Agent round does not run in a folder that is only an input; one in the output freezes where it works", { timeout: 60_000 }, async t => {
  const h = await openAgentHost(t);
  const session = await h.actions.invoke(agentHostCapabilities.createSession, ["fixture", { title: "在输出目录里", directory: h.at(h.output) }]);
  await assert.rejects(h.actions.invoke(agentHostCapabilities.startRun, ["fixture", { session, task: "改代码", role_id: "reader", directory: h.at(h.input) }]), INPUT_ONLY);
  assert.deepEqual(h.starts, [], "the Runtime was not asked");
  // The same start in the output reaches the Runtime, with the folders it was read under frozen into the round (says where, not whether).
  await assert.rejects(h.actions.invoke(agentHostCapabilities.startRun, ["fixture", { session, task: "改代码", role_id: "reader", directory: h.at(h.output) }]), /runs nothing/u);
  assert.deepEqual(h.starts.map(request => request.role?.directories), [{ directories_revision: "directories-1", output: "output", inputs: ["input"], execution: { kind: "output" } }]);
});

test("S-directory-output-only SSC-15 CODING-WORKTREE-01 CODING-WORKTREE-03 an Agent round runs in a worktree the Host made of the output and freezes that worktree as where it works; once it is gone the round is refused", { timeout: 60_000 }, async t => {
  const h = await openAgentHost(t);
  await writeFile(join(h.output.canonical_path, "README.md"), "fixture\n");
  execFileSync("git", ["init", "-q", h.output.canonical_path]);
  gitIn(h.output.canonical_path, "add", "README.md");
  gitIn(h.output.canonical_path, "commit", "-q", "-m", "fixture");
  // A plugin makes the worktree in its derived directory beside the output (batch 109-2); the Host finds it there for that installation.
  const worktrees = testWorktreePort(h.output.canonical_path, { install_key: h.installId }), made = await worktrees.create(writerId("worktree-use"));
  t.after(() => worktrees.vcs.close());
  const tree = { canonical_path: made.directory, realpath_verified: true as const };
  const session = await h.actions.invoke(agentHostCapabilities.createSession, ["fixture", { title: "在输出目录里", directory: h.at(h.output) }]);
  // The round runs in the worktree: the Runtime is given it, and the round's record says it ran there, by the worktree's id.
  await assert.rejects(h.actions.invoke(agentHostCapabilities.startRun, ["fixture", { session, task: "改代码", role_id: "reader", directory: tree }]), /runs nothing/u);
  assert.deepEqual(h.starts.map(request => [request.directory?.canonical_path, request.role?.directories?.execution]),
    [[tree.canonical_path, { kind: "worktree", worktree_id: made.worktree_id }]]);
  assert.equal(h.starts[0]!.role?.directories?.output, "output", "the project's output is still the output");
  // An input stays only an input, worktree or not.
  await assert.rejects(h.actions.invoke(agentHostCapabilities.startRun, ["fixture", { session, task: "改代码", role_id: "reader", directory: h.at(h.input) }]), INPUT_ONLY);
  // Integrated and removed, the worktree is no place to run: refused, never swapped for the output.
  gitIn(h.output.canonical_path, "worktree", "remove", "--force", tree.canonical_path);
  await assert.rejects(h.actions.invoke(agentHostCapabilities.startRun, ["fixture", { session, task: "改代码", role_id: "reader", directory: tree }]), { code: "agent.directory_unauthorized" });
  assert.equal(h.starts.length, 1, "the Runtime was asked once, for the worktree that was there");
});
