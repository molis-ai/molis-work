// SECURITY-INVARIANTS S-git-plugin-command-scope (batch 109-2, specs/unified-partition-plugins/git-plugin-contract-design.md §2(a), §3): a plugin
// runs `git` only through the platform's restricted executor `services.vcs`, and only as its allow-list, directories, presets and
// call binding say. Every refusal here asserts that nothing happened: no plugin run reached the process port (a counting port over the real
// one), or the disk and the live index are byte for byte what they were. The ten groups follow design §3; S-53 and S-11 have their rows too.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { rmSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  createVcsInstall, createVcsReadClient, createVcsWriteClient, planVcsRun, pluginVcsFor, readKeptPackage, spawnVcsProcess,
  type VcsDirectoryPort, type VcsProcessPort, type VcsProcessRequest, type VcsReadCall, type VcsReviewBinding,
} from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginVcsClient, PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";

const exec = promisify(execFile);
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
/** A hooks directory the host's own environment names through `GIT_CONFIG_COUNT`/`KEY_0`/`VALUE_0`: no run may inherit it. */
const INHERITED_HOOKS = "/tmp/molis-inherited-hooks";
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
const git = async (cwd: string, ...args: string[]) => (await exec("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], { cwd, env: cleanEnv })).stdout;
const gitWithIndex = (cwd: string, index: string, input: string, ...args: string[]) => new Promise<void>((resolve, reject) => {
  const child = execFile("git", args, { cwd, env: { ...cleanEnv, GIT_INDEX_FILE: index } }, error => error ? reject(error) : resolve());
  child.stdin?.end(input);
});

interface Fixture {
  root: string; out: string; temp: string;
  requests: VcsProcessRequest[];
  state: { active: boolean; granted: boolean; revoked: boolean; open: boolean; before: () => Promise<void> };
  read: PluginVcsClient;
  install: ReturnType<typeof createVcsInstall>;
  directories: VcsDirectoryPort;
  process: VcsProcessPort;
  writer(review?: Partial<VcsReviewBinding>, options?: { before?: () => Promise<void>; signal?: AbortSignal }): PluginVcsWriteClient & { close(): Promise<void> };
  runs(): number;
  blob(file: string): Promise<string>;
}

const REVIEW_FILES = [
  { path: "a.txt", before_text: "one\n", after_text: "uno\n", before_mode: "100644", after_mode: "100644" },
  { path: "linkdir/x.txt", before_text: null, after_text: "x\n", before_mode: null, after_mode: "100644" },
] as const;
const review = (files: ReadonlyArray<{ path: string; before_text: string | null; after_text: string | null; before_mode: "100644" | "100755" | null; after_mode: "100644" | "100755" | null }> = REVIEW_FILES): VcsReviewBinding => ({
  workspace_id: "out", paths: ["a.txt"],
  document: { shape: "file-changes", action_text: { owner: "920e5488-c8d1-41dc-a336-5bcfd3581a69", key: "git.review.stage.action" } as never, files: files.map(file => ({ ...file })) },
});

let shared: Promise<Fixture> | undefined;
/** One set of repositories for the whole file: a read-write folder, a read-only one, a parent repository, a pointer elsewhere, a link and a moved work tree. */
function fixture(): Promise<Fixture> {
  shared ??= (async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "vcs-scope-")));
    process.once("exit", () => { rmSync(root, { recursive: true, force: true }); });
    const projects = path.join(root, "projects"), out = path.join(projects, "out"), input = path.join(projects, "in"), parent = path.join(projects, "parent");
    const temp = path.join(root, "tmp"), elsewhere = path.join(root, "elsewhere"), moved = path.join(projects, "wt");
    for (const dir of [out, input, parent, path.join(parent, "child"), path.join(projects, "ptr"), temp, elsewhere, moved, path.join(root, "worktree-elsewhere")]) await mkdir(dir, { recursive: true });
    for (const repo of [out, input, parent, moved]) await git(repo, "init", "-q", "-b", "main");
    await writeFile(path.join(out, "a.txt"), "one\n"); await writeFile(path.join(out, "b.txt"), "two\n");
    await git(out, "add", "."); await git(out, "commit", "-qm", "base");
    await git(path.join(root, "projects"), "init", "-q", "--bare", path.join(root, "remote.git"));
    await git(out, "remote", "add", "origin", path.join(root, "remote.git"));
    await writeFile(path.join(projects, "ptr", ".git"), "gitdir: ../out/.git\n");
    await symlink(out, path.join(projects, "link"));
    await git(moved, "config", "core.worktree", path.join(root, "worktree-elsewhere"));
    // The person's own global and system configuration, named in their login environment (decision 96).
    await writeFile(path.join(root, "person.gitconfig"), "[user]\n\tname = Person\n\temail = person@example.invalid\n");
    await writeFile(path.join(root, "person-system.gitconfig"), "");
    const folders: Record<string, { path: string; writable: boolean }> = {
      out: { path: out, writable: true }, in: { path: input, writable: false }, child: { path: path.join(parent, "child"), writable: false },
      ptr: { path: path.join(projects, "ptr"), writable: false }, link: { path: path.join(projects, "link"), writable: false }, moved: { path: moved, writable: false },
    };
    // The directory library as the Host's catalog answers it: an unknown folder is not the project's, a read-only one is refused for writing.
    const directories: VcsDirectoryPort = {
      async workspace(projectId, workspaceId, mode) {
        const folder = projectId === "p1" ? folders[workspaceId] : undefined;
        if (!folder) throw new ActionError("projects.directory_revoked", "not this project's folder", { text_key: "" });
        if (mode === "write" && !folder.writable) throw new ActionError("projects.directory_read_only", "read-only", { text_key: "", details: { workspace_id: workspaceId } });
        return folder;
      },
    };
    const requests: VcsProcessRequest[] = [];
    const processPort: VcsProcessPort = request => { requests.push(request); return spawnVcsProcess(request); };
    const state = { active: true, granted: true, revoked: false, open: true, before: async () => {} };
    const install = createVcsInstall({
      plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69", install_id: "install-1", project_id: "p1", programs: ["git"], directories, process: processPort, tempRoot: temp,
      environment: { ...cleanEnv, GIT_DIR: elsewhere, GIT_WORK_TREE: elsewhere, Git_Work_Tree: elsewhere, GIT_CONFIG_PARAMETERS: "'core.hooksPath'='/tmp'", GIT_CONFIG_COUNT: "21", GIT_CONFIG_KEY_20: "core.hooksPath", GIT_CONFIG_VALUE_20: INHERITED_HOOKS, GIT_CONFIG_GLOBAL: path.join(root, "person.gitconfig"), GIT_CONFIG_SYSTEM: path.join(root, "person-system.gitconfig"), GIT_CONFIG_NOSYSTEM: "1", GH_REPO: "someone/else", GH_HOST: "example.invalid", GIT_SSH_COMMAND: "ssh -o BatchMode=yes" },
      assertInstall: () => {
        if (!state.active) throw new ActionError("vcs.not_given", "stopped", { text_key: "" });
        if (!state.granted) throw new ActionError("vcs.not_given", "vcs:run withdrawn", { text_key: "" });
      },
    });
    const call: VcsReadCall = {
      project_id: "p1", origin: { kind: "background", entry: "background", actor_id: "plugin:920e5488-c8d1-41dc-a336-5bcfd3581a69", project_id: "p1" },
      check: () => { if (state.revoked) throw new ActionError("actions.forbidden", "revoked", { text_key: "" }); }, beforeEffect: () => state.before(), open: () => state.open,
    };
    const read = createVcsReadClient(install, () => call);
    return {
      root, out, temp, requests, state, read, install, directories, process: processPort,
      writer: (binding = {}, options = {}) => createVcsWriteClient({ install, signal: options.signal ?? new AbortController().signal,
        beforeEffect: options.before ?? (async () => {}), review: { ...review(), ...binding } }),
      runs: () => requests.filter(request => request.purpose === "run").length,
      blob: async file => (await git(out, "rev-parse", `HEAD:${file}`)).trim(),
    };
  })();
  return shared;
}

/** Refused with `code`, and no plugin run started meanwhile. */
async function refused(f: Fixture, run: () => Promise<unknown>, code: string | RegExp, label?: string): Promise<void> {
  const before = f.runs();
  await assert.rejects(run, (error: unknown) => {
    const actual = (error as { code?: string }).code ?? String(error);
    if (typeof code === "string") assert.equal(actual, code, label); else assert.match(actual, code, label);
    return true;
  }, label);
  assert.equal(f.runs(), before, `${label ?? code}: nothing started`);
}

const status = { program: "git", args: ["status", "--porcelain=v1", "-z"], directory: { workspace_id: "out" } } as const;

test("S-git-plugin-command-scope ① an installed package may declare vcs; a call without vcs:run, or once the person took the allow back, is refused, and nothing starts", async () => {
  const f = await fixture();
  const manifest: PluginManifest = { plugin_uuid: "6a9860a3-0147-470a-b12d-2e70e7902a7a", name: "probe",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [{ permission: "vcs:run", reason: "probe" }], vcs: { programs: ["git"] },
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } };
  // Any package may use Git (user decision 130): the install preview reads it, and the person agrees to it there as its own line. Was: refused.
  // (This bare package lacks its files, so the reader stops on those; what is checked is that Git is no reason to stop.)
  try { readKeptPackage({ manifest: manifest as never, files: [] }); } catch (error) { assert.doesNotMatch(String((error as Error).message), /vcs|版本控制/u); }
  const context = { install_id: "i", plugin_id: manifest.plugin_uuid, installation_generation: "1", grants: ["vcs:run"], requireGrant: () => {} } as Partial<PluginStartContext> as PluginStartContext;
  // The person's lasting allow of vcs:run, as the Host's permission service keeps it; `allowed` false is the person taking it back.
  const allow = { allowed: true };
  const storedAllows = () => ({ whileAllowed: () => { if (!allow.allowed) throw new ActionError("plugin.grant_denied", "插件没有 vcs:run 授权", { text_key: "" }); return () => {}; }, end() {}, close() {} });
  const host = { home: f.root, manifest, context, project_id: "p1", assertActive: () => {}, process: f.process, storedAllows };
  // No `vcs:run` and no `vcs`: no service at all; `vcs` without the permission is a declaration error.
  assert.equal(pluginVcsFor({ ...host, manifest: { ...manifest, permissions: [], vcs: undefined } as PluginManifest }), undefined);
  assert.throws(() => pluginVcsFor({ ...host, manifest: { ...manifest, permissions: [] } as PluginManifest }), (error: unknown) => (error as { code?: string }).code === "plugin.declaration_invalid");
  // `vcs:run` alone (batch 113 #2627, coordinator ruling 12-05, not the user's words; was: a declaration error): the plugin drives actions
  // that run git, such as Git's, on its holding, and gets no service of its own to run git.
  assert.equal(pluginVcsFor({ ...host, manifest: { ...manifest, vcs: undefined } as PluginManifest }), undefined);
  // The running action names vcs:run itself (batch 113 #2627 security review, coordinator ruling 12-05, not the user's words): an action of
  // the plugin that does not is refused with vcs.not_given before anything starts, so its callers cannot run git on the plugin's holding.
  const own = pluginVcsFor(host)!;
  try {
    const running = (permissions: string[]) => runInPluginAction({ install_id: "i", installation_generation: "1", caller: { actor_id: "web-user", project_id: "p1", permissions, audience: "user",
      principal: { kind: "human", entry: "workbench" }, signal: new AbortController().signal, beforeEffect: async () => {} } as ActionExecutionContext,
      definition: createActionDefinition("probe.read", "query", { title: "read", description: "read", scope: "project", audiences: ["user"], permissions, subject_kinds: [],
        input_schema: { type: "object" }, output_schema: { type: "object" } }) }, () => own.client.run(status));
    await refused(f, async () => running(["workspace:read"]), "vcs.not_given", "an action that does not name vcs:run");
    // The person took the allow back: the next run is refused before any process (user decision 130, C-09).
    allow.allowed = false;
    await refused(f, async () => running(["vcs:run"]), "vcs.not_given", "an action naming vcs:run, once the person took the allow back");
    allow.allowed = true;
  } finally { await own.dispose(); }
  // An owned installation whose grant was withdrawn: every call is refused before any process.
  f.state.granted = false;
  try { await refused(f, () => f.read.run(status), "vcs.not_given"); } finally { f.state.granted = true; }
});

test("S-git-plugin-command-scope ② programs, subcommands and options outside the allow-list, abbreviations, dash values and bad refnames are refused", async () => {
  const f = await fixture();
  const w = f.writer();
  const dir = { workspace_id: "out" };
  const cases: Array<[string, () => Promise<unknown>, string]> = [
    ["program sh", () => f.read.run({ program: "sh" as never, args: ["-c", "true"], directory: dir }), "vcs.program_not_allowed"],
    ["subcommand gc", () => f.read.run({ program: "git", args: ["gc"], directory: dir }), "vcs.subcommand_not_allowed"],
    ["subcommand branch", () => w.run({ program: "git", args: ["branch", "-c", "x"], directory: dir }), "vcs.subcommand_not_allowed"],
    ["alias as subcommand", () => f.read.run({ program: "git", args: ["st"], directory: dir }), "vcs.subcommand_not_allowed"],
    ["global option first", () => f.read.run({ program: "git", args: ["--git-dir=/tmp", "status"], directory: dir }), "vcs.option_refused"],
    ["unlisted value", () => f.read.run({ program: "git", args: ["status", "--porcelain=v2"], directory: dir }), "vcs.value_invalid"],
    ["unlisted option", () => f.read.run({ program: "git", args: ["diff", "--stat"], directory: dir }), "vcs.option_not_allowed"],
    ["abbreviation --porc", () => f.read.run({ program: "git", args: ["status", "--porc=v1"], directory: dir }), "vcs.option_not_allowed"],
    ["abbreviation --no-v", () => w.run({ program: "git", args: ["commit", "--no-v", "-F", "-"], directory: dir, stdin: "m" }), "vcs.option_not_allowed"],
    ["abbreviation --outp", () => f.read.run({ program: "git", args: ["diff", "--outp=/tmp/x"], directory: dir }), "vcs.option_refused"],
    ["switch short -c", () => w.run({ program: "git", args: ["switch", "-c", "x"], directory: dir }), "vcs.option_refused"],
    ["space form for = option", () => f.read.run({ program: "git", args: ["status", "--porcelain", "v1"], directory: dir }), "vcs.option_not_allowed"],
    ["dash value", () => w.run({ program: "git", args: ["switch", "--create=-evil"], directory: dir }), "vcs.value_invalid"],
    ["dash ref", () => f.read.run({ program: "git", args: ["rev-parse", "--verify", "--end-of-options", "-q"], directory: dir }), "vcs.ref_invalid"],
    ["bad refname ..", () => w.run({ program: "git", args: ["switch", "--end-of-options", "bad..name"], directory: dir }), "vcs.ref_invalid"],
    ["bad refname .lock", () => w.run({ program: "git", args: ["switch", "--create=topic.lock"], directory: dir }), "vcs.value_invalid"],
    ["bad refname @{", () => f.read.run({ program: "git", args: ["rev-parse", "--verify", "--end-of-options", "main@{1}"], directory: dir }), "vcs.ref_invalid"],
    ["ref without --end-of-options", () => f.read.run({ program: "git", args: ["rev-parse", "--verify", "HEAD"], directory: dir }), "vcs.value_invalid"],
    ["NUL", () => f.read.run({ program: "git", args: ["status", "--porcelain=v1\0"], directory: dir }), "vcs.value_invalid"],
    ["too many", () => f.read.run({ program: "git", args: ["ls-files", "--", ...Array.from({ length: 600 }, (_, i) => `f${i}`)], directory: dir }), "vcs.args_too_large"],
    ["presets written by the plugin", () => f.read.run({ ...status, presets: [{ "core.hooksPath": "/tmp" } as never] }), "vcs.value_invalid"],
  ];
  for (const [label, run, code] of cases) await refused(f, run, code, label);
  // The second line of defence is set on every run: git refuses an abbreviation itself.
  await f.read.run(status);
  assert.equal(f.requests.at(-1)!.env.GIT_TEST_DISALLOW_ABBREVIATED_OPTIONS, "1");
});

test("S-git-plugin-command-scope ③ --output, -o, -t and --template are refused, and so is every program but git", async () => {
  const f = await fixture(), w = f.writer(), dir = { workspace_id: "out" };
  const cases: Array<[string, () => Promise<unknown>]> = [
    ["--output", () => f.read.run({ program: "git", args: ["diff", "--output=/tmp/x"], directory: dir })],
    ["-o", () => f.read.run({ program: "git", args: ["log", "-o", "/tmp/x"], directory: dir })],
    ["-t", () => w.run({ program: "git", args: ["commit", "-t", "/etc/passwd"], directory: dir })],
    ["--template", () => w.run({ program: "git", args: ["commit", "--template=/etc/passwd"], directory: dir })],
  ];
  for (const [label, run] of cases) await refused(f, run, "vcs.option_refused", label);
  // GitHub is written to through the connected account alone: its command-line program, signed in as whoever it is, never runs.
  for (const args of [["--version"], ["auth", "status"], ["api", "/user"], ["pr", "create", "--title=t"]]) {
    for (const client of [f.read, w]) await refused(f, () => client.run({ program: "gh" as never, args, directory: dir }), "vcs.program_not_allowed", args.join(" "));
  }
  assert.equal(await f.read.available("gh" as never), false);
});

test("S-git-plugin-command-scope ② decision 91: commit takes --cleanup=verbatim and no other cleanup mode or form", () => {
  const plan = (...args: string[]) => planVcsRun({ program: "git", args: ["commit", ...args], stdin: "m", hasScratchIndex: false }, "write", new Set(["git"] as const));
  assert.deepEqual(plan("-F", "-").argv, ["commit", "-F", "-"]);
  assert.deepEqual(plan("--cleanup=verbatim", "-F", "-").argv, ["commit", "--cleanup=verbatim", "-F", "-"]);
  assert.deepEqual(plan("-F", "-", "--cleanup=verbatim").argv, ["commit", "-F", "-", "--cleanup=verbatim"]);
  for (const args of [["--cleanup=strip", "-F", "-"], ["--cleanup=scissors", "-F", "-"], ["--cleanup=whitespace", "-F", "-"], ["--cleanup=default", "-F", "-"],
    ["--cleanup=", "-F", "-"], ["--cleanup", "verbatim", "-F", "-"], ["--cleanup=verbatim", "--cleanup=verbatim", "-F", "-"], ["--cleanup=verbatim"]]) {
    assert.throws(() => plan(...args), (error: ActionError) => error.code.startsWith("vcs."), args.join(" "));
  }
});

test("S-git-plugin-command-scope ④ directories outside what the call may use are refused: unknown, input for writing, outside the derived area, .., links", async () => {
  const f = await fixture();
  const w = f.writer();
  await refused(f, () => f.read.run({ ...status, directory: { workspace_id: "nope" } }), "projects.directory_revoked", "unknown folder");
  await refused(f, () => w.run({ program: "git", args: ["commit", "-F", "-"], directory: { workspace_id: "in" }, stdin: "m" }), "vcs.directory_denied", "write outside the review's folder");
  await refused(f, () => f.writer({ workspace_id: "in" }).run({ program: "git", args: ["commit", "-F", "-"], directory: { workspace_id: "in" }, stdin: "m" }), "projects.directory_read_only", "read-only folder for writing");
  await refused(f, () => f.read.run({ ...status, directory: { workspace_id: "out", derived: "../x" } }), "vcs.directory_denied", "derived name with ..");
  await refused(f, () => f.read.run({ ...status, directory: { workspace_id: "out", derived: "never-made" } }), "vcs.directory_denied", "derived directory not allocated");
  await refused(f, () => f.read.run({ program: "git", args: ["ls-files", "--", "../b.txt"], directory: { workspace_id: "out" } }), "vcs.path_invalid", "path with ..");
  await refused(f, () => f.read.run({ program: "git", args: ["ls-files", "--", "/etc/passwd"], directory: { workspace_id: "out" } }), "vcs.path_invalid", "absolute path");
  await refused(f, () => f.read.run({ ...status, directory: { workspace_id: "link" } }), "vcs.directory_denied", "a folder reached through a link");
  await refused(f, () => f.read.readFile({ directory: { workspace_id: "out" }, path: "a.txt" }), "vcs.directory_denied", "project folder read through readFile");
  await refused(f, () => f.read.run({ ...status, directory: { workspace_id: "out", path: "/" } as never }), "vcs.directory_denied", "a directory form the platform does not know");
  await refused(f, () => w.allocate({ workspace_id: "out", name: "../escape" }), "vcs.value_invalid", "derived name");
  await refused(f, () => w.run({ program: "git", args: ["worktree", "add", "-b", "x", "not-allocated", "0".repeat(40)], directory: { workspace_id: "out" } }), "vcs.directory_denied", "worktree add outside an allocation");
});

test("S-git-plugin-command-scope ⑤ a parent repository and a .git pointer elsewhere are refused; an allocated derived work tree's back-pointer is accepted", async () => {
  const f = await fixture();
  await refused(f, () => f.read.run({ ...status, directory: { workspace_id: "child" } }), "vcs.not_a_repository", "a folder inside another repository");
  await refused(f, () => f.read.run({ ...status, directory: { workspace_id: "ptr" } }), "vcs.parent_repository", ".git pointing elsewhere");
  await refused(f, () => f.read.run({ ...status, directory: { workspace_id: "moved" } }), /^vcs\.(parent_repository|not_a_repository)$/u, "core.worktree moving the work tree");
  // The control: an allocated derived work tree whose .git names the read-write folder's worktrees and is named back.
  const w = f.writer();
  const derived = await w.allocate({ workspace_id: "out", name: "w1" });
  assert.deepEqual(derived, { workspace_id: "out", derived: "w1" });
  const head = (await git(f.out, "rev-parse", "HEAD")).trim();
  const added = await w.run({ program: "git", args: ["worktree", "add", "-b", "molis-work/writer/w1", "w1", head], directory: { workspace_id: "out" }, presets: ["no-hooks"] });
  assert.equal(added.exit_code, 0, added.stderr);
  const before = f.runs();
  const inDerived = await f.read.run({ ...status, directory: derived });
  assert.equal(inDerived.exit_code, 0, inDerived.stderr);
  assert.equal(f.runs(), before + 1);
  // A directory in the namespace whose .git names another repository is not a derived work tree.
  const checkout = await realpath(f.requests.filter(request => request.purpose === "run").at(-1)!.cwd);
  const sample = "予算\n".repeat(160_000), bytes = Buffer.byteLength(sample);
  await writeFile(path.join(checkout, "long.txt"), sample);
  const input = { directory: derived, path: "long.txt" };
  assert.equal((await f.read.readFile({ ...input, max_bytes: bytes })).text, sample);
  await assert.rejects(f.read.readFile({ ...input, max_bytes: bytes - 1 }), {
    code: "vcs.output_too_large", text_key: "workbench.plugin-vcs.error.file-too-large", text_args: { limit: bytes - 1 }, details: { max_bytes: bytes - 1 },
  });
  await writeFile(path.join(checkout, "other.bin"), Buffer.from([0]));
  await assert.rejects(f.read.readFile({ directory: derived, path: "other.bin" }), { code: "vcs.file_invalid", text_key: "workbench.project.error.text-only" });
  const namespace = path.dirname(checkout);
  await mkdir(path.join(namespace, "w2"));
  await writeFile(path.join(namespace, "w2", ".git"), `gitdir: ${path.join(f.root, "projects", "in", ".git")}\n`);
  await refused(f, () => f.read.run({ ...status, directory: { workspace_id: "out", derived: "w2" } }), "vcs.parent_repository", "derived .git elsewhere");
  await w.close();
});

test("S-git-plugin-command-scope ⑥ reading paths from stdin is refused, and --index-info without -z, with modes 120000 or 160000, a wrong id length, an unreviewed path or too many records is refused", async () => {
  const f = await fixture();
  const dir = { workspace_id: "out" };
  await refused(f, () => f.read.run({ program: "git", args: ["check-attr", "--stdin", "filter"], directory: dir }), "vcs.option_refused", "check-attr --stdin");
  await refused(f, () => f.read.run({ program: "git", args: ["ls-files", "--pathspec-from-file=list"], directory: dir }), "vcs.option_refused", "--pathspec-from-file");
  await refused(f, () => f.writer().run({ program: "git", args: ["apply", "-"], directory: dir, stdin: "" }), "vcs.subcommand_not_allowed", "apply -");
  const w = f.writer();
  const scratch = await w.scratch();
  const scratch_index = await scratch.index({ directory: dir, from: "live", name: "index" });
  const oid = await f.blob("a.txt");
  const indexInfo = (stdin: string, args = ["update-index", "-z", "--index-info"]) => () => w.run({ program: "git", args, directory: dir, stdin, scratch_index });
  await refused(f, indexInfo(`100644 ${oid}\ta.txt\0`, ["update-index", "--index-info"]), "vcs.index_info_invalid", "without -z");
  await refused(f, indexInfo(`120000 ${oid}\ta.txt\0`), "vcs.index_info_invalid", "120000");
  await refused(f, indexInfo(`160000 ${oid}\ta.txt\0`), "vcs.index_info_invalid", "160000");
  await refused(f, indexInfo(`100644 ${oid.slice(1)}\ta.txt\0`), "vcs.index_info_invalid", "id length");
  await refused(f, indexInfo(`100644 ${oid}\tb.txt\0`), "vcs.outside_review", "unreviewed path");
  await refused(f, indexInfo(`100644 ${oid}\t.git/config\0`), "vcs.path_invalid", ".git path");
  await refused(f, indexInfo(`100644 ${oid}\ta.txt\0`.repeat(5)), "vcs.index_info_invalid", "five records of one path");
  await refused(f, indexInfo(`100644 ${oid}\ta.txt\0`.repeat(2049)), "vcs.index_info_invalid", "2,049 records");
  await refused(f, indexInfo(`100644 ${oid}\ta.txt`), "vcs.index_info_invalid", "not NUL-terminated");
  await refused(f, () => f.read.run({ program: "git", args: ["update-index", "-z", "--index-info"], directory: dir, stdin: "" }), "vcs.call_unbound", "reading client");
  // The control: a reviewed record goes into the scratch index.
  const ok = await indexInfo(`100644 ${oid}\ta.txt\0`)();
  assert.equal(ok.exit_code, 0, ok.stderr);
  await w.close();
});

test("S-git-plugin-command-scope ⑦ a push to a URL or an unconfigured remote and a local configuration value outside its rule are refused", async () => {
  const f = await fixture();
  const w = f.writer();
  const dir = { workspace_id: "out" };
  const head = (await git(f.out, "rev-parse", "HEAD")).trim();
  const push = (remote: string, presets?: Parameters<PluginVcsWriteClient["run"]>[0]["presets"]) => () =>
    w.run({ program: "git", args: ["push", "--no-force", "--no-follow-tags", "--recurse-submodules=no", "--end-of-options", remote, `${head}:refs/heads/main`], directory: dir, ...(presets ? { presets } : {}) });
  await refused(f, push("https://example.invalid/x.git"), "vcs.remote_refused", "URL");
  await refused(f, push("/tmp/elsewhere.git"), "vcs.remote_refused", "path as remote");
  await refused(f, push("upstream"), "vcs.remote_refused", "unconfigured remote");
  await refused(f, push("origin", [{ pinned_push_remote: "upstream" }]), "vcs.remote_refused", "pinned alias of another remote");
  await refused(f, () => w.run({ program: "git", args: ["push", "--end-of-options", "origin", `+${head}:refs/heads/main`], directory: dir }), "vcs.ref_invalid", "forced refspec");
  await refused(f, () => w.run({ program: "git", args: ["config", "--local", "branch.main.remote", "https://evil.invalid/x.git"], directory: dir }), "vcs.config_refused", "remote as URL");
  await refused(f, () => w.run({ program: "git", args: ["config", "--local", "branch.main.remote", "upstream"], directory: dir }), "vcs.config_refused", "unconfigured remote");
  await refused(f, () => w.run({ program: "git", args: ["config", "--local", "branch.main.merge", "main"], directory: dir }), "vcs.config_refused", "merge not refs/heads");
  await refused(f, () => w.run({ program: "git", args: ["config", "--local", "branch.main.molisWorkOrigin", JSON.stringify({ version: 1, owner: "/elsewhere", base: head })], directory: dir }), "vcs.config_refused", "origin naming another owner");
  assert.equal((await git(f.out, "config", "--local", "--list")).includes("branch.main"), false, "no configuration written");
  // The control: the pinned alias of the configured remote pushes the reviewed commit to the URL it resolved to.
  const pushed = await push("origin", [{ pinned_push_remote: "origin" }, "no-hooks"])();
  assert.equal(pushed.exit_code, 0, pushed.stderr);
  assert.match(f.requests.at(-1)!.argv.join(" "), /molis-reviewed-/u, "the alias, not the name, is what ran");

  // P1-3 Part A: push enforces remoteReadConfiguration (rejecting local REMOTE_PROGRAMS incl. vcs/receivepack and ext::/helper://)
  // while preserving the person's global gitconfig credential helper / SSH settings, and gitPinnedRemote never copies vcs/receivepack.
  for (const [key, value] of [["core.sshCommand", "touch /tmp/x"], ["credential.helper", "!touch /tmp/x"], ["credential.https://example.invalid.helper", "!touch /tmp/x"], ["remote.origin.vcs", "evil"], ["remote.origin.uploadpack", "/bin/sh"], ["remote.origin.receivepack", "/bin/sh"]] as const) {
    await git(f.out, "config", key, value);
    await refused(f, push("origin", [{ pinned_push_remote: "origin" }, "no-hooks"]), "vcs.remote_refused", `push refuses local ${key}`);
    await refused(f, push("origin", ["no-hooks"]), "vcs.remote_refused", `unpinned push refuses local ${key}`);
    await git(f.out, "config", "--unset", key);
  }
  const pushMark = path.join(f.root, "push-ext-ran"), personConfig = path.join(f.root, "person.gitconfig");
  await git(f.out, "config", "--file", personConfig, "protocol.ext.allow", "always");
  for (const address of [`ext::touch ${pushMark}`, "helper://example.invalid/x"]) {
    await git(f.out, "remote", "add", "oddpush", address);
    await refused(f, push("oddpush", [{ pinned_push_remote: "oddpush" }, "no-hooks"]), "vcs.remote_refused", `push refuses ${address}`);
    await git(f.out, "remote", "remove", "oddpush");
  }
  await assert.rejects(lstat(pushMark), { code: "ENOENT" });
  await git(f.out, "config", "--file", personConfig, "--unset", "protocol.ext.allow");
  // Global ~/.gitconfig credential.helper and remote.origin.receivepack are NOT rejected by local/worktree check, and receivepack is NOT copied to the pinned alias.
  await git(f.out, "config", "--file", personConfig, "credential.helper", "cache");
  await git(f.out, "config", "--file", personConfig, "remote.origin.receivepack", "/bin/false");
  try {
    const withGlobal = await push("origin", [{ pinned_push_remote: "origin" }, "no-hooks"])();
    assert.equal(withGlobal.exit_code, 0, `global credential helper preserved and global receivepack not copied to alias: ${withGlobal.stderr}`);
    const lastEnv = f.requests.at(-1)!.env;
    const keys = Object.entries(lastEnv).filter(([k]) => k.startsWith("GIT_CONFIG_KEY_")).map(([, v]) => v);
    assert.ok(keys.includes("protocol.ext.allow"), "push enforces protocol.ext.allow=never");
    assert.equal(keys.some(k => k.endsWith(".vcs") || k.endsWith(".receivepack")), false, "gitPinnedRemote never copies vcs or receivepack");
  } finally {
    await git(f.out, "config", "--file", personConfig, "--unset", "credential.helper").catch(() => undefined);
    await git(f.out, "config", "--file", personConfig, "--unset", "remote.origin.receivepack").catch(() => undefined);
  }
  await w.close();
});

test("S-git-plugin-command-scope ⑦ a read asks a remote only where a branch is, only while an uncertain operation is checked, and starts no program the repository names", async () => {
  const f = await fixture(), directory = { workspace_id: "out" }, head = (await git(f.out, "rev-parse", "HEAD")).trim();
  await git(f.out, "push", "-q", "origin", `${head}:refs/heads/asked`);
  const reader = (reconciling: boolean) => createVcsReadClient(f.install, () => call(reconciling));
  const bound = new Map<boolean, VcsReadCall>();
  const call = (reconciling: boolean) => {
    if (!bound.has(reconciling)) bound.set(reconciling, { project_id: "p1", origin: { kind: "background", entry: "background", actor_id: "plugin:920e5488-c8d1-41dc-a336-5bcfd3581a69", project_id: "p1" },
      reconciling, check: () => {}, beforeEffect: async () => {}, open: () => true });
    return bound.get(reconciling)!;
  };
  const checking = reader(true), pinned = [{ pinned_push_remote: "origin" }] as const;
  const ask = (client: PluginVcsClient, args: readonly string[], presets?: Parameters<PluginVcsClient["run"]>[0]["presets"]) => () => client.run({ program: "git", args: ["ls-remote", ...args], directory, ...(presets ? { presets } : {}) });
  const where = ["--refs", "--end-of-options", "origin", "refs/heads/asked"];
  await refused(f, ask(reader(false), where, pinned), "vcs.remote_refused", "outside such a check");
  await refused(f, ask(f.writer(), where, pinned), "vcs.remote_refused", "inside an execution");
  await refused(f, ask(checking, where), "vcs.remote_refused", "without the pinned alias");
  await refused(f, ask(checking, ["--refs", "--end-of-options", "https://example.invalid/x.git", "refs/heads/asked"], pinned), "vcs.remote_refused", "URL");
  await refused(f, ask(checking, ["--refs", "--end-of-options", "upstream", "refs/heads/asked"], [{ pinned_push_remote: "upstream" }]), "vcs.remote_refused", "unconfigured remote");
  await refused(f, ask(checking, ["--refs", "--end-of-options", "origin"], pinned), "vcs.remote_refused", "everything there is");
  await refused(f, ask(checking, ["--refs", "--end-of-options", "origin", "refs/tags/v1"], pinned), "vcs.ref_invalid", "no branch");
  await refused(f, ask(checking, ["--refs", "--end-of-options", "origin", "refs/heads/*"], pinned), "vcs.ref_invalid", "a pattern");
  await refused(f, ask(checking, ["--refs", "--upload-pack=/bin/sh", "--end-of-options", "origin", "refs/heads/asked"], pinned), "vcs.option_refused", "a program");
  for (const [key, value] of [["core.sshCommand", "touch /tmp/x"], ["credential.helper", "!touch /tmp/x"], ["credential.https://example.invalid.helper", "!touch /tmp/x"], ["remote.origin.vcs", "x"], ["remote.origin.uploadpack", "/bin/sh"]] as const) {
    await git(f.out, "config", key, value);
    await refused(f, ask(checking, where, pinned), "vcs.remote_refused", key);
    await git(f.out, "config", "--unset", key);
  }
  // An address that is reached through a program is refused, also where the person allows such ones for themselves.
  const mark = path.join(f.root, "ext-ran"), person = path.join(f.root, "person.gitconfig");
  await git(f.out, "config", "--file", person, "protocol.ext.allow", "always");
  const odd = ask(checking, ["--refs", "--end-of-options", "odd", "refs/heads/asked"], [{ pinned_push_remote: "odd" }]);
  for (const address of [`ext::touch ${mark}`, "helper://example.invalid/x"]) {
    await git(f.out, "remote", "add", "odd", address);
    await refused(f, odd, "vcs.remote_refused", address);
    await git(f.out, "remote", "remove", "odd");
  }
  await assert.rejects(lstat(mark), { code: "ENOENT" });
  await git(f.out, "config", "--file", person, "--unset", "protocol.ext.allow");
  // One that takes the connection and never answers is given up at the caller's deadline, which nothing else may name.
  const silent = createServer(() => {}).listen(0, "127.0.0.1"); await once(silent, "listening");
  await git(f.out, "remote", "add", "odd", `git://127.0.0.1:${(silent.address() as AddressInfo).port}/x`);
  await assert.rejects(checking.run({ program: "git", args: ["ls-remote", "--refs", "--end-of-options", "odd", "refs/heads/asked"], directory, presets: [{ pinned_push_remote: "odd" }], timeout_ms: 1000 }), { code: "vcs.timeout" });
  silent.close(); await git(f.out, "remote", "remove", "odd");
  await refused(f, () => f.read.run({ ...status, timeout_ms: 1000 }), "vcs.value_invalid", "a deadline for anything else");
  const answered = await ask(checking, where, pinned)();
  assert.deepEqual([answered.exit_code, answered.stdout], [0, `${head}\trefs/heads/asked\n`]);
  assert.match(f.requests.at(-1)!.argv.join(" "), /molis-reviewed-/u, "the alias, not the name, is what ran");
});

test("S-git-plugin-command-scope ⑧ S-53 signature placeholders, a plugin's own -c, alias.* and core.hooksPath are refused; reads carry no-hooks, no-content-filters and gpg programs set to false", async () => {
  const f = await fixture();
  const dir = { workspace_id: "out" };
  await refused(f, () => f.read.run({ program: "git", args: ["log", "-1", "--format=%H %G?"], directory: dir }), "vcs.format_refused", "%G");
  await refused(f, () => f.read.run({ program: "git", args: ["for-each-ref", "--format=%(signature)", "refs/heads"], directory: dir }), "vcs.format_refused", "%(signature");
  await refused(f, () => f.read.run({ program: "git", args: ["-c", "alias.st=!sh", "status"], directory: dir }), "vcs.option_refused", "-c before the subcommand");
  // Keeping the person's configuration files (decision 96) does not let a plugin name configuration through an environment variable either.
  await refused(f, () => f.read.run({ program: "git", args: ["--config-env=core.hooksPath=HOME", "status"], directory: dir }), "vcs.option_refused", "--config-env before the subcommand");
  await refused(f, () => f.read.run({ program: "git", args: ["--config-env", "core.hooksPath=HOME", "status"], directory: dir }), "vcs.option_refused", "--config-env as its own word");
  await refused(f, () => f.read.run({ program: "git", args: ["config", "--get", "alias.st"], directory: dir }), "vcs.config_refused", "alias.*");
  await refused(f, () => f.writer().run({ program: "git", args: ["config", "--local", "core.hooksPath", "hooks"], directory: dir }), "vcs.config_refused", "core.hooksPath");
  // A configured content filter that would leave a mark when it ran.
  const mark = path.join(f.root, "filter-ran");
  await git(f.out, "config", "filter.probe.clean", `sh -c 'touch ${mark}; cat'`);
  await writeFile(path.join(f.out, "probe.dat"), "data\n");
  await writeFile(path.join(f.out, ".git", "info", "attributes"), "*.dat filter=probe\n");
  await git(f.out, "-c", "filter.probe.clean=cat", "add", "probe.dat");
  await writeFile(path.join(f.out, "probe.dat"), "changed\n");
  const result = await f.read.run({ program: "git", args: ["diff", "--name-status", "-z"], directory: dir });
  assert.equal(result.exit_code, 0, result.stderr);
  const ran = f.requests.at(-1)!;
  const pairs = Array.from({ length: Number(ran.env.GIT_CONFIG_COUNT) }, (_, i) => `${ran.env[`GIT_CONFIG_KEY_${i}`]}=${ran.env[`GIT_CONFIG_VALUE_${i}`]}`);
  for (const pair of ["core.hooksPath=/dev/null", "gpg.program=false", "gpg.ssh.program=false", "gpg.x509.program=false", "filter.probe.clean=", "filter.probe.required=false"]) {
    assert.ok(pairs.includes(pair), `${pair} in ${pairs.join(" ")}`);
  }
  assert.deepEqual(ran.argv.slice(0, 6), ["--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false"]);
  assert.ok(ran.argv.includes("--no-ext-diff") && ran.argv.includes("--no-textconv"), "external diff and textconv are off for a read");
  // The environment is the platform's: inherited GIT_* and GH_REPO/GH_HOST gone, this machine's credential helper kept, the fixed ones set.
  // The global and system configuration files the person's login environment names are theirs and kept (decision 96: their identity,
  // credential helper and safe.directory); GIT_CONFIG_NOSYSTEM and GIT_CONFIG_PARAMETERS are not and are cleared, whatever the case of the name (Windows reads `Git_Work_Tree` as `GIT_WORK_TREE`).
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_NOSYSTEM", "GH_REPO", "GH_HOST", "Git_Work_Tree"]) assert.equal(ran.env[key], undefined, key);
  // The inherited GIT_CONFIG_COUNT/KEY_20/VALUE_20 are cleared: the count and pairs are only the platform's presets. The inherited pair sits
  // at an index the presets never reach, so overwriting from index 0 cannot hide a pair that was passed on.
  assert.equal(ran.env.GIT_CONFIG_KEY_20, undefined); assert.equal(ran.env.GIT_CONFIG_VALUE_20, undefined);
  assert.equal(Object.keys(ran.env).filter(key => /^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(key)).length, 2 * Number(ran.env.GIT_CONFIG_COUNT), "only the presets' pairs");
  assert.ok(!Object.values(ran.env).includes(INHERITED_HOOKS), "the inherited core.hooksPath is not passed on");
  assert.equal(ran.env.GIT_CONFIG_GLOBAL, path.join(f.root, "person.gitconfig"));
  assert.equal(ran.env.GIT_CONFIG_SYSTEM, path.join(f.root, "person-system.gitconfig"));
  assert.equal(ran.env.GIT_SSH_COMMAND, "ssh -o BatchMode=yes");
  assert.equal(ran.env.GIT_CEILING_DIRECTORIES, path.dirname(f.out));
  assert.equal(ran.env.GIT_OPTIONAL_LOCKS, "0"); assert.equal(ran.env.GIT_TERMINAL_PROMPT, "0"); assert.equal(ran.env.GH_PROMPT_DISABLED, "1");
  assert.equal(await lstat(mark).catch(() => null), null, "the repository's filter did not run");
  await git(f.out, "rm", "-q", "-f", "--cached", "probe.dat"); await rm(path.join(f.out, "probe.dat")); await rm(path.join(f.out, ".git", "info", "attributes"));
  await git(f.out, "config", "--unset", "filter.probe.clean");
  // The kept global file is the one Git reads: a commit the plugin makes carries the person's identity from it (decision 96).
  await writeFile(path.join(f.out, "identity.txt"), "who\n");
  await git(f.out, "add", "identity.txt");
  const committed = await f.writer().run({ program: "git", args: ["commit", "-F", "-"], directory: dir, stdin: "identity" });
  assert.equal(committed.exit_code, 0, committed.stderr);
  assert.ok(!Object.values(f.requests.at(-1)!.env).includes(INHERITED_HOOKS), "a write does not inherit core.hooksPath either");
  const author = await f.read.run({ program: "git", args: ["log", "-1", "--format=%ae"], directory: dir });
  assert.equal(author.stdout.trim(), "person@example.invalid");
  // Decision 91: with --cleanup=verbatim the commit keeps the person's message as written, its spaces and blank lines included.
  await writeFile(path.join(f.out, "verbatim.txt"), "v\n");
  await git(f.out, "add", "verbatim.txt");
  const message = "keep the spaces  \n\n\n# and this line\nend  ";
  const verbatim = await f.writer().run({ program: "git", args: ["commit", "--cleanup=verbatim", "-F", "-"], directory: dir, stdin: message });
  assert.equal(verbatim.exit_code, 0, verbatim.stderr);
  assert.ok((await f.read.run({ program: "git", args: ["log", "-1", "--format=%B"], directory: dir })).stdout.startsWith(message));
});

test("S-git-plugin-command-scope ⑨ S-11 writeReviewedFiles and publishIndex refuse what the review did not name, changed files, links, .git paths and a busy or moved index, leaving disk and index unchanged", async () => {
  const f = await fixture();
  const dir = { workspace_id: "out" };
  const disk = async () => [await readFile(path.join(f.out, "a.txt"), "utf8"), await readFile(path.join(f.out, "b.txt"), "utf8"), (await readdir(f.out)).sort().join(",")].join("|");
  const before = await disk();
  const fingerprint = sha256("one\n");
  const w = f.writer();
  const file = (overrides: Record<string, unknown> = {}) => ({ path: "a.txt", before_fingerprint: fingerprint, after_text: "uno\n", after_mode: "100644" as const, ...overrides });
  await refused(f, () => w.writeReviewedFiles({ directory: dir, files: [file({ path: "b.txt" })] }), "vcs.outside_review", "not in the review");
  await refused(f, () => w.writeReviewedFiles({ directory: dir, files: [file({ before_fingerprint: "0".repeat(64) })] }), "vcs.fingerprint_mismatch", "changed since the review");
  await refused(f, () => w.writeReviewedFiles({ directory: dir, files: [file({ after_text: "other\n" })] }), "vcs.outside_review", "not the reviewed text");
  await refused(f, () => w.writeReviewedFiles({ directory: dir, files: [file({ after_mode: "100755" })] }), "vcs.outside_review", "not the reviewed mode");
  for (const name of [".git/config", ".GIT/config", "git~1/config", ".g‌it/config", ".git. /config"]) {
    await refused(f, () => w.writeReviewedFiles({ directory: dir, files: [file({ path: name })] }), "vcs.path_invalid", name);
    assert.throws(() => f.writer({ document: review([{ path: name, before_text: null, after_text: "x", before_mode: null, after_mode: "100644" }]).document }), (error: unknown) => (error as { code?: string }).code === "vcs.path_invalid");
  }
  // A link anywhere on the path: the file outside is not created.
  await symlink(path.join(f.root, "elsewhere"), path.join(f.out, "linkdir"));
  await refused(f, () => w.writeReviewedFiles({ directory: dir, files: [file(), { path: "linkdir/x.txt", before_fingerprint: null, after_text: "x\n", after_mode: "100644" }] }), "vcs.link_refused", "link on the path");
  assert.equal(await lstat(path.join(f.root, "elsewhere", "x.txt")).catch(() => null), null);
  await rm(path.join(f.out, "linkdir"));
  // A derived directory is not the folder itself: reviewed writes go only to the review's own folder.
  await refused(f, () => w.writeReviewedFiles({ directory: { workspace_id: "out", derived: "w1" }, files: [file()] }), /^vcs\.directory_denied$/u, "derived directory");
  assert.equal(await disk(), before, "the disk is unchanged");

  // publishIndex: the live index stays byte for byte what it was after every refusal.
  const liveIndex = path.join(f.out, ".git", "index");
  const indexBefore = await readFile(liveIndex);
  const { checksum } = await w.indexState({ directory: dir });
  const scratch = await w.scratch();
  const scratchIndex = (name: string) => scratch.index({ directory: dir, from: "live", name });
  const scratchPath = async (name: string) => {
    for (const entry of await readdir(f.temp)) { const candidate = path.join(f.temp, entry, name); if (await lstat(candidate).catch(() => null)) return candidate; }
    throw new Error("scratch index not found");
  };
  const blobB = await f.blob("b.txt");
  const changed = await scratchIndex("outside");
  await gitWithIndex(f.out, await scratchPath("outside"), `100644 ${blobB}\tb2.txt\0`, "update-index", "-z", "--index-info");
  await refused(f, () => w.publishIndex({ directory: dir, scratch_index: changed, expected: checksum }), "vcs.outside_review", "a path outside the review");
  const linked = await scratchIndex("symlink");
  await gitWithIndex(f.out, await scratchPath("symlink"), `120000 ${blobB}\ta.txt\0`, "update-index", "-z", "--index-info");
  await refused(f, () => w.publishIndex({ directory: dir, scratch_index: linked, expected: checksum }), "vcs.file_invalid", "120000 at a reviewed path");
  const staged = await scratchIndex("staged");
  await gitWithIndex(f.out, await scratchPath("staged"), `100644 ${blobB}\ta.txt\0`, "update-index", "-z", "--index-info");
  await refused(f, () => w.publishIndex({ directory: dir, scratch_index: staged, expected: "0".repeat(64) }), "vcs.index_changed", "expected does not match");
  assert.equal((await w.indexState({ directory: dir })).locked, false);
  await writeFile(liveIndex + ".lock", "someone else's");
  assert.deepEqual(await w.indexState({ directory: dir }), { checksum, locked: true }, "indexState says another writer holds the lock");
  await refused(f, () => w.publishIndex({ directory: dir, scratch_index: staged, expected: checksum }), "vcs.index_locked", "index.lock exists");
  assert.equal(await readFile(liveIndex + ".lock", "utf8"), "someone else's", "another process's lock is left alone");
  await rm(liveIndex + ".lock");
  assert.deepEqual(await readFile(liveIndex), indexBefore, "the live index is unchanged");
  // The control: the reviewed change publishes.
  await w.publishIndex({ directory: dir, scratch_index: staged, expected: checksum });
  assert.match(await git(f.out, "ls-files", "--stage", "--", "a.txt"), new RegExp(blobB, "u"));
  await git(f.out, "reset", "-q", "--", "a.txt");
  await w.close();
});

// 115-9, decision 116: one press commits what was fixed and nothing the person has staged beside it. The index of such a commit is a scratch one, so it is
// held to the review file by file: the last commit, and over it every reviewed file as the card shows it.
test("S-git-plugin-command-scope ⑨ a commit from a scratch index holds the reviewed files as reviewed and nothing else, and leaves what is staged alone", async () => {
  const f = await fixture(), dir = { workspace_id: "out" }, base = (await git(f.out, "rev-parse", "HEAD")).trim(), liveIndex = path.join(f.out, ".git", "index");
  const document = review([{ path: "a.txt", before_text: "one\n", after_text: "uno\n", before_mode: "100644", after_mode: "100644" }, { path: "new.txt", before_text: null, after_text: "new\n", before_mode: null, after_mode: "100755" }]).document;
  await writeFile(path.join(f.out, "b.txt"), "the person's own\n"); await git(f.out, "add", "b.txt");
  const staged = await readFile(liveIndex), w = f.writer({ document, paths: [] }), scratch = await w.scratch();
  const index = async (from: "live" | "head" | "empty", name: string, files: readonly (readonly [file: string, mode: string, text: string])[]) => {
    const scratch_index = await scratch.index({ directory: dir, from, name });
    for (const [file, mode, text] of files) {
      const oid = (await w.run({ program: "git", args: ["hash-object", "-w", "--stdin"], directory: dir, stdin: text, scratch_index })).stdout.trim();
      await w.run({ program: "git", args: ["update-index", "-z", "--index-info"], directory: dir, stdin: `${mode} ${oid}\t${file}\0`, scratch_index });
    }
    return scratch_index;
  };
  const commit = (writer: PluginVcsWriteClient, scratch_index: Awaited<ReturnType<typeof index>>) => writer.run({ program: "git", args: ["commit", "--cleanup=verbatim", "-F", "-"], directory: dir, stdin: "only the fix", scratch_index });
  const both = [["a.txt", "100644", "uno\n"], ["new.txt", "100755", "new\n"]] as const, whole = await index("head", "whole", both);
  for (const [label, scratch_index] of [
    ["what the person staged", await index("live", "live", both)], ["everything else of the last commit gone", await index("empty", "empty", both)], ["a reviewed file left out", await index("head", "part", [both[0]])],
    ["not the reviewed text", await index("head", "other", [both[1], ["a.txt", "100644", "dos\n"]])], ["not the reviewed mode", await index("head", "mode", [both[0], ["new.txt", "100644", "new\n"]])],
  ] as const) await refused(f, () => commit(w, scratch_index), "vcs.outside_review", label);
  for (const name of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"]) {
    await writeFile(path.join(f.out, ".git", name), base + "\n");
    await refused(f, () => commit(w, whole), "vcs.outside_review", name);
    await rm(path.join(f.out, ".git", name));
  }
  const words = f.writer({ document: { shape: "operation", action_text: document.action_text, fields: [] }, paths: ["a.txt", "new.txt"] }), own = await (await words.scratch()).index({ directory: dir, from: "head", name: "index" });
  await refused(f, () => commit(words, own), "vcs.outside_review", "a review that shows no files");
  await words.close();
  assert.equal((await git(f.out, "rev-parse", "HEAD")).trim(), base, "nothing was committed");
  assert.deepEqual(await readFile(liveIndex), staged);
  // The control: what was reviewed is what is committed.
  assert.equal((await commit(w, whole)).exit_code, 0);
  assert.equal(await git(f.out, "show", "--format=%s", "--raw", "--abbrev=1", "HEAD").then(text => text.replaceAll(/[0-9a-f]+ [0-9a-f]+ (?=[AM]\t)/gu, "")), "only the fix\n\n:100644 100644 M\ta.txt\n:000000 100755 A\tnew.txt\n");
  assert.equal((await git(f.out, "rev-parse", "HEAD^")).trim(), base);
  assert.deepEqual(await readFile(liveIndex), staged, "what the person staged is as it was");
  await w.close();
  await git(f.out, "reset", "-q", "--hard", base);
});

test("A reviewed write interrupted after the first file asks the person to check what changed", async t => {
  const f = await fixture();
  const files = ["first.txt", "second.txt"].map(name => ({ path: name, before_text: null, after_text: name, before_mode: null, after_mode: "100644" as const }));
  const cancel = new AbortController();
  const writer = f.writer(review(files), { signal: cancel.signal, before: async () => {
    if ((await readdir(f.out)).includes("first.txt")) cancel.abort();
  } });
  t.after(async () => {
    await writer.close();
    for (const file of files) await rm(path.join(f.out, file.path), { force: true });
  });
  await assert.rejects(writer.writeReviewedFiles({ directory: { workspace_id: "out" },
    files: files.map(({ path, after_text, after_mode }) => ({ path, before_fingerprint: null, after_text, after_mode })) }), {
    code: "vcs.uncertain", text_key: "workbench.plugin-vcs.error.partial-write", recovery: "check_result", details: { written: 1 },
  });
  assert.equal(await readFile(path.join(f.out, "first.txt"), "utf8"), "first.txt");
  await assert.rejects(lstat(path.join(f.out, "second.txt")), { code: "ENOENT" });
});

test("S-git-plugin-command-scope ⑩ writing outside a review's execution, a failing beforeEffect, a cancelled call, a stopped installation and a source run refused before execution start nothing", async () => {
  const f = await fixture();
  const dir = { workspace_id: "out" };
  // Reading has no writing primitives, and a writing subcommand is refused on it.
  for (const name of ["publishIndex", "writeReviewedFiles", "allocate"]) assert.equal(name in f.read, false, name);
  await refused(f, () => f.read.run({ program: "git", args: ["commit", "-F", "-"], directory: dir, stdin: "m" }), "vcs.call_unbound", "commit while reading");
  // A write client whose execution ended refuses everything.
  const ended = f.writer();
  await ended.close();
  await refused(f, () => ended.run(status), "vcs.call_unbound", "after close");
  await refused(f, () => ended.allocate({ workspace_id: "out", name: "late" }), "vcs.call_unbound", "allocate after close");
  // The execution's beforeEffect refuses: nothing starts, nothing is written.
  const fenced = f.writer({}, { before: async () => { throw new ActionError("agent.review_execution_stale", "stale", { text_key: "" }); } });
  await refused(f, () => fenced.run({ program: "git", args: ["commit", "-F", "-"], directory: dir, stdin: "m" }), "agent.review_execution_stale", "write beforeEffect");
  await refused(f, () => fenced.writeReviewedFiles({ directory: dir, files: [{ path: "a.txt", before_fingerprint: sha256("one\n"), after_text: "uno\n", after_mode: "100644" }] }), "agent.review_execution_stale", "write beforeEffect for files");
  assert.equal(await readFile(path.join(f.out, "a.txt"), "utf8"), "one\n");
  f.state.before = async () => { throw new ActionError("actions.forbidden", "revoked at the fence", { text_key: "" }); };
  try { await refused(f, () => f.read.run(status), "actions.forbidden", "read beforeEffect"); } finally { f.state.before = async () => {}; }
  // A cancelled execution, a revoked call, an ended call and a stopped installation.
  const controller = new AbortController(); controller.abort();
  await refused(f, () => f.writer({}, { signal: controller.signal }).run(status), "vcs.cancelled", "cancelled execution");
  f.state.revoked = true;
  try { await refused(f, () => f.read.run(status), "actions.forbidden", "revoked call"); } finally { f.state.revoked = false; }
  f.state.open = false;
  try { await refused(f, () => f.read.run(status), "vcs.call_unbound", "ended call"); } finally { f.state.open = true; }
  f.state.active = false;
  try { await refused(f, () => f.read.run(status), "vcs.not_given", "stopped installation"); } finally { f.state.active = true; }
  // A source run whose session gained a running child after approval: the agent host's port refuses it, and nothing runs.
  const sourceRun = { session_id: "s1", run_id: "r1" };
  const asked: unknown[] = [];
  const guarded = createVcsInstall({ plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69", install_id: "install-2", project_id: "p1", programs: ["git"], directories: f.directories, process: f.process, tempRoot: f.temp, assertInstall: () => {},
    sourceRuns: { resolveSourceRun: async caller => { asked.push(caller); throw new ActionError("agent.review_source_running", "a child started", { text_key: "" }); } } });
  const coding = { plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "coding-install" };
  const readAs = (calling: typeof coding | null) => createVcsReadClient(guarded, () => ({ project_id: "p1", origin: { kind: "background", entry: "background", actor_id: "p", project_id: "p1" }, calling,
    check: () => {}, beforeEffect: async () => {}, open: () => true }));
  await refused(f, () => readAs(coding).run({ ...status, directory: { source_run: sourceRun } }), "agent.review_source_running", "source run refused");
  // Whose run it is, is asked of the plugin that called the action (design §2(b) B3), never of the executor's own installation.
  assert.deepEqual(asked, [{ ...coding, project_id: "p1" }]);
  // A read no plugin called has no owner to compare with: refused before the frozen place is looked up.
  await refused(f, () => readAs(null).run({ ...status, directory: { source_run: sourceRun } }), "vcs.source_foreign", "source run with no calling plugin");
  assert.equal(asked.length, 1);
  await refused(f, () => f.read.run({ ...status, directory: { source_run: sourceRun } }), "vcs.unavailable", "no frozen-place port");
  await refused(f, () => f.writer().run({ program: "git", args: ["commit", "-F", "-"], directory: { source_run: sourceRun }, stdin: "m" }), "vcs.directory_denied", "writing in a run's place");
  // A disposed installation refuses everything.
  await guarded.dispose();
  await refused(f, () => readAs(coding).run(status), "vcs.not_given", "disposed");
});

test("S-git-plugin-command-scope ⑩ what the person's press approved, with no card read, only stages, commits and takes the last commit back; every other write starts nothing", async () => {
  const f = await fixture(), directory = { workspace_id: "out" }, w = f.writer({ local_press: true }), head = (await git(f.out, "rev-parse", "HEAD")).trim();
  const write = (...args: string[]) => () => w.run({ program: "git", args, directory });
  for (const args of [["push", "--no-force", "--no-follow-tags", "--recurse-submodules=no", "--end-of-options", "origin", `${head}:refs/heads/main`], ["pull", "--no-rebase", "--no-edit"], ["merge", "--no-edit", "--end-of-options", "main"],
    ["merge", "--abort"], ["switch", "--create=pressed"], ["switch", "--end-of-options", "main"]]) await refused(f, write(...args), "vcs.call_unbound", args.join(" "));
  await refused(f, () => w.writeReviewedFiles({ directory, files: [{ path: "a.txt", before_fingerprint: sha256("one\n"), after_text: "uno\n", after_mode: "100644" }] }), "vcs.call_unbound", "a file on disk");
  await refused(f, () => w.allocate({ workspace_id: "out", name: "pressed" }), "vcs.call_unbound", "a directory");
  assert.equal(await readFile(path.join(f.out, "a.txt"), "utf8"), "one\n");
  // Taking a commit back is one form only, on whatever client; reading has none.
  for (const args of [["reset", "--hard", "HEAD^"], ["reset", "--soft", "HEAD~2"], ["reset", "--soft", head], ["reset", "--soft"], ["reset", "HEAD^"]]) for (const client of [w, f.writer()])
    await refused(f, () => client.run({ program: "git", args, directory }), "vcs.value_invalid", args.join(" "));
  await refused(f, () => f.read.run({ program: "git", args: ["reset", "--soft", "HEAD^"], directory }), "vcs.call_unbound", "reset while reading");

  await writeFile(path.join(f.out, "pressed.txt"), "new\n"); await git(f.out, "add", "pressed.txt");
  assert.equal((await w.run({ program: "git", args: ["commit", "--cleanup=verbatim", "-F", "-"], directory, stdin: "pressed" })).exit_code, 0);
  assert.equal((await git(f.out, "rev-parse", "HEAD^")).trim(), head);
  assert.equal((await w.run({ program: "git", args: ["reset", "--soft", "HEAD^"], directory })).exit_code, 0);
  assert.deepEqual([(await git(f.out, "rev-parse", "HEAD")).trim(), await git(f.out, "status", "--porcelain")], [head, "A  pressed.txt\n"], "the commit is gone, and what it held is staged");
  await w.close();
  await git(f.out, "rm", "-qf", "pressed.txt");
});

test("S-git-plugin-command-scope a scratch area belongs to its call and is removed when the call ends", async () => {
  const f = await fixture();
  const w = f.writer();
  const scratch = await w.scratch();
  await scratch.write("ours.txt", "base\n");
  assert.equal(await scratch.read("ours.txt"), "base\n");
  await assert.rejects(() => scratch.write("../escape", "x"), (error: unknown) => (error as { code?: string }).code === "vcs.scratch_invalid");
  // Another call cannot name it.
  const other = f.writer();
  await refused(f, () => other.run({ program: "git", args: ["merge-file", "-p", `${scratch.scratch_id}/ours.txt`, `${scratch.scratch_id}/ours.txt`, `${scratch.scratch_id}/ours.txt`], directory: { workspace_id: "out" } }), "vcs.scratch_invalid", "another call's scratch");
  const merged = await w.run({ program: "git", args: ["merge-file", "-p", `${scratch.scratch_id}/ours.txt`, `${scratch.scratch_id}/ours.txt`, `${scratch.scratch_id}/ours.txt`], directory: { workspace_id: "out" } });
  assert.equal(merged.stdout, "base\n");
  const areas = (await readdir(f.temp)).length;
  await w.close(); await other.close();
  assert.equal((await readdir(f.temp)).length, areas - 1, "the closed execution's scratch area is gone");
});

/**
 * A repository of its own for the once-per-call checks (S-53, ⑤): an isolated HOME whose global configuration is a link into a dotfiles
 * folder, a second project folder, and an executor whose every process start and `vcs.run` record is kept. `call()` is one action call.
 */
async function vetFixture(t: { after(fn: () => Promise<void> | void): void }, options: { gitVar?: "unanswered" } = {}) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "vcs-vet-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, "home"), repo = path.join(root, "projects", "repo"), other = path.join(root, "projects", "other"), temp = path.join(root, "tmp");
  for (const dir of [path.join(home, "dotfiles"), repo, other, temp]) await mkdir(dir, { recursive: true });
  await writeFile(path.join(home, "dotfiles", "gitconfig"), "");
  await symlink(path.join(home, "dotfiles", "gitconfig"), path.join(home, ".gitconfig"));
  for (const dir of [repo, other]) {
    await git(dir, "init", "-q", "-b", "main");
    await writeFile(path.join(dir, "probe.dat"), "data\n");
    await git(dir, "-c", "commit.gpgsign=false", "add", "."); await git(dir, "-c", "commit.gpgsign=false", "commit", "-qm", "base");
  }
  // The file every diff compares through the clean filter of whatever driver the attributes name.
  await writeFile(path.join(repo, ".git", "info", "attributes"), "*.dat filter=late\n");
  await writeFile(path.join(repo, "probe.dat"), "changed\n");
  const environment: NodeJS.ProcessEnv = { ...cleanEnv, HOME: home };
  delete environment.XDG_CONFIG_HOME;
  const requests: VcsProcessRequest[] = [], records: unknown[] = [];
  const folders: Record<string, string> = { repo, other };
  const install = createVcsInstall({
    plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69", install_id: "vet-1", project_id: "p1", programs: ["git"], tempRoot: temp, environment,
    directories: { async workspace(_project, id) {
      if (!folders[id]) throw new ActionError("projects.directory_revoked", "not this project's folder", { text_key: "" });
      return { path: folders[id]!, writable: true };
    } },
    process: request => {
      requests.push(request);
      if (options.gitVar === "unanswered") {
        // `git var` as an older Git answers it: no such variable, usage, exit 129.
        if (request.argv[0] === "var") return Promise.resolve({ exit_code: 129, stdout: "", stderr: "usage: git var" });
        // And a machine with no system or global file yet: the listing names only the repository's own files.
        if (request.argv.includes("--show-origin")) return spawnVcsProcess(request).then(result => {
          const tokens = result.stdout.split("\0"), kept: string[] = [];
          for (let i = 0; i + 1 < tokens.length; i += 2) if (!tokens[i]!.startsWith("file:") || tokens[i]!.startsWith("file:.git/")) kept.push(tokens[i]!, tokens[i + 1]!);
          return { ...result, stdout: kept.length ? `${kept.join("\0")}\0` : "" };
        });
      }
      return spawnVcsProcess(request);
    },
    observe: () => ({ record: (fact: unknown) => { records.push(fact); } }) as never,
    assertInstall: () => {},
  });
  t.after(() => install.dispose());
  const call = (): PluginVcsClient => {
    const bound: VcsReadCall = { project_id: "p1", origin: { kind: "background", entry: "background", actor_id: "plugin:920e5488-c8d1-41dc-a336-5bcfd3581a69", project_id: "p1" },
      check: () => {}, beforeEffect: async () => {}, open: () => true };
    return createVcsReadClient(install, () => bound);
  };
  const writer = () => createVcsWriteClient({ install, signal: new AbortController().signal, beforeEffect: async () => {},
    review: { workspace_id: "repo", paths: [], document: { shape: "file-changes", action_text: { owner: "920e5488-c8d1-41dc-a336-5bcfd3581a69", key: "git.review.stage.action" } as never, files: [] } } });
  const probes = () => requests.filter(request => request.purpose === "probe").length;
  const runs = () => requests.filter(request => request.purpose === "run").length;
  const diff = { program: "git", args: ["diff", "--name-status", "-z"], directory: { workspace_id: "repo" } } as const;
  /** The configuration pairs the last run started with. */
  const pairs = () => {
    const ran = requests.filter(request => request.purpose === "run").at(-1)!;
    return Array.from({ length: Number(ran.env.GIT_CONFIG_COUNT ?? 0) }, (_, i) => `${ran.env[`GIT_CONFIG_KEY_${i}`]}=${ran.env[`GIT_CONFIG_VALUE_${i}`]}`);
  };
  /** Probes one call's runs cost. */
  const cost = async (runsOf: () => Promise<unknown>) => {
    const before = probes();
    await runsOf();
    return probes() - before;
  };
  // Warm the executor (the program's version, where this Git keeps its configuration): asked once, not per call.
  assert.equal((await call().run(diff)).exit_code, 0);
  return { root, home, repo, other, requests, records, call, writer, probes, runs, diff, pairs, cost };
}

test("S-53 S-git-plugin-command-scope ⑤ the two checks run once per call and place: N runs, sequential or concurrent, cost what one run costs; another call, another folder and a derived folder are checked again", async t => {
  const v = await vetFixture(t);
  let client = v.call();
  const one = await v.cost(() => client.run(v.diff));
  assert.ok(one > 0, "a call's first run in a place checks it");
  client = v.call();
  const sequential = await v.cost(async () => { for (let i = 0; i < 5; i++) assert.equal((await client.run(v.diff)).exit_code, 0); });
  assert.equal(sequential, one, "five runs in one call check the place as often as one run");
  client = v.call();
  const concurrent = await v.cost(() => Promise.all(Array.from({ length: 5 }, () => client.run(v.diff))));
  assert.equal(concurrent, one, "five concurrent runs in one call share one check");
  // Another call in the same place is checked again: nothing carries over from one action call to the next.
  assert.equal(await v.cost(() => v.call().run(v.diff)), one, "another call");
  // Another folder of the same call is checked on its own.
  client = v.call();
  await client.run(v.diff);
  assert.equal(await v.cost(() => client.run({ ...v.diff, directory: { workspace_id: "other" } })), one, "another folder");
  // A derived folder of the same read-write folder is a place of its own.
  const w = v.writer();
  const derived = await w.allocate({ workspace_id: "repo", name: "w1" });
  const head = (await git(v.repo, "rev-parse", "HEAD")).trim();
  assert.equal((await w.run({ program: "git", args: ["worktree", "add", "-b", "molis-work/writer/w1", "w1", head], directory: { workspace_id: "repo" }, presets: ["no-hooks"] })).exit_code, 0);
  await w.close();
  client = v.call();
  await client.run(v.diff);
  assert.equal(await v.cost(() => client.run({ ...v.diff, directory: derived })), one, "a derived folder");
});

test("S-53 S-git-plugin-command-scope ⑤ checked once, still refused: within one call a filter added to the repository, a global configuration whose link target changes or that appears, a commondir that appears, a moved work tree and an included file are all seen before the next run", async t => {
  const v = await vetFixture(t);
  const client = v.call();
  assert.equal((await client.run(v.diff)).exit_code, 0);
  const marks: string[] = [];
  /** A clean filter that leaves a mark when it runs; the run must turn it off and the mark must not appear. */
  const filter = (name: string) => {
    const mark = path.join(v.root, `ran-${name}`);
    marks.push(mark);
    return `[filter "${name}"]\n\tclean = sh -c 'touch ${mark}; cat'\n`;
  };
  /** The place is checked and that check is held: the next run starts no check (so what follows is seen through the held check). */
  const held = async (label: string) => {
    await client.run(v.diff);
    assert.equal(await v.cost(() => client.run(v.diff)), 0, `${label}: the check is held before the change`);
  };
  const turnedOff = async (name: string, label: string) => {
    await writeFile(path.join(v.repo, ".git", "info", "attributes"), `*.dat filter=${name}\n`);
    const result = await client.run(v.diff);
    assert.equal(result.exit_code, 0, `${label}: ${result.stderr}`);
    assert.ok(v.pairs().includes(`filter.${name}.clean=`) && v.pairs().includes(`filter.${name}.required=false`), `${label}: ${v.pairs().join(" ")}`);
  };
  // The repository's own configuration, changed after the call checked it.
  await held("repository configuration");
  await git(v.repo, "config", "filter.late.clean", `sh -c 'touch ${path.join(v.root, "ran-late")}; cat'`);
  marks.push(path.join(v.root, "ran-late"));
  await turnedOff("late", "repository configuration");
  // The global configuration is a link into a dotfiles folder: the target changes, the link does not.
  await held("global configuration's link target");
  await writeFile(path.join(v.home, "dotfiles", "gitconfig"), filter("globe"));
  await turnedOff("globe", "global configuration's link target");
  // A global configuration file that did not exist when the call checked the place.
  await held("global configuration that appeared");
  await mkdir(path.join(v.home, ".config", "git"), { recursive: true });
  await writeFile(path.join(v.home, ".config", "git", "config"), filter("xdg"));
  await turnedOff("xdg", "global configuration that appeared");
  // A commondir that appears in the repository's own .git moves where Git reads the shared configuration (Git honors it there too):
  // a copy of the repository's .git whose configuration names a filter, seen before the next run and turned off.
  await held("commondir");
  const shared = path.join(v.root, "shared.git");
  await cp(path.join(v.repo, ".git"), shared, { recursive: true });
  await git(v.root, "--git-dir", shared, "config", "filter.common.clean", `sh -c 'touch ${path.join(v.root, "ran-common")}; cat'`);
  marks.push(path.join(v.root, "ran-common"));
  await writeFile(path.join(v.repo, ".git", "commondir"), `${shared}\n`);
  await turnedOff("common", "a commondir that appeared");
  await rm(path.join(v.repo, ".git", "commondir"));
  // core.worktree moving the work tree after the check: refused, nothing starts.
  await held("moved work tree");
  await git(v.repo, "config", "core.worktree", path.join(v.root, "elsewhere"));
  const before = v.runs();
  await assert.rejects(() => client.run(v.diff), (error: unknown) => /^vcs\.(parent_repository|not_a_repository)$/u.test((error as { code?: string }).code ?? ""));
  assert.equal(v.runs(), before, "a moved work tree starts nothing");
  await git(v.repo, "config", "--unset", "core.worktree");
  // A configuration that includes another file is checked before every run, and a filter added to the included file is turned off.
  await held("include");
  await writeFile(path.join(v.repo, "included.cfg"), "");
  await git(v.repo, "config", "include.path", "../included.cfg");
  const once = await v.cost(() => client.run(v.diff));
  assert.ok(once > 0 && await v.cost(() => client.run(v.diff)) === once, "with an include, every run checks again");
  await writeFile(path.join(v.repo, "included.cfg"), filter("inc"));
  await turnedOff("inc", "an included file");
  for (const mark of marks) assert.equal(await lstat(mark).catch(() => null), null, `${path.basename(mark)}: the configured filter did not run`);
});

test("S-53 S-git-plugin-command-scope ⑤ ⑩ a write of the same execution that may change configuration or work tree makes the next run check again; one that only fills a scratch index does not", async t => {
  const v = await vetFixture(t);
  const w = v.writer();
  const read = { ...v.diff, args: ["status", "--porcelain=v1", "-z"] };
  const one = await v.cost(() => w.run(read));
  assert.equal(await v.cost(() => w.run(read)), 0, "checked once in this execution");
  const scratch = await w.scratch();
  const index = await scratch.index({ directory: { workspace_id: "repo" }, from: "empty", name: "index" });
  assert.equal((await w.run({ program: "git", args: ["read-tree", "--empty"], directory: { workspace_id: "repo" }, scratch_index: index })).exit_code, 0);
  assert.equal(await v.cost(() => w.run(read)), 0, "a scratch-index write leaves the checks standing");
  assert.equal((await w.run({ program: "git", args: ["switch", "--create=other-branch"], directory: { workspace_id: "repo" }, presets: ["no-hooks"] })).exit_code, 0);
  assert.equal(await v.cost(() => w.run(read)), one, "after a switch the place is checked again");
  await w.close();
});

test("S-53 C-02 the configuration listing's values stay inside the check: a token in a remote URL is in no refusal and no record", async t => {
  const v = await vetFixture(t);
  // A marker standing for a credential in a configuration value, made per run so it is never a fixed value in the repository.
  const token = `vetting-marker-${process.pid}-${Date.now()}`;
  await git(v.repo, "config", "remote.origin.url", `https://someone:${token}@example.invalid/repo.git`);
  await git(v.repo, "config", "credential.helper", `store --file=/tmp/${token}`);
  const client = v.call();
  assert.equal((await client.run(v.diff)).exit_code, 0);
  assert.equal(await v.cost(() => client.run(v.diff)), 0, "the check is held");
  await git(v.repo, "config", "core.worktree", path.join(v.root, "elsewhere"));
  let refusal: unknown;
  await assert.rejects(() => client.run(v.diff), (error: unknown) => { refusal = error; return error instanceof ActionError && (error.code.startsWith("vcs.") || error.code.startsWith("actions.")); });
  await git(v.repo, "config", "--unset", "core.worktree");
  // A configuration Git cannot read, the token on the broken line: the listing fails and its output stays inside the check too.
  await client.run(v.diff);
  assert.equal(await v.cost(() => client.run(v.diff)), 0, "the check is held again");
  const config = path.join(v.repo, ".git", "config"), kept = await readFile(config, "utf8");
  await writeFile(config, `${kept}[broken\n\ttoken = ${token}\n`);
  let unreadable: unknown;
  await assert.rejects(() => client.run(v.diff), (error: unknown) => { unreadable = error; return error instanceof ActionError && (error.code.startsWith("vcs.") || error.code.startsWith("actions.")); });
  await writeFile(config, kept);
  for (const failure of [refusal, unreadable]) {
    const error = failure as ActionError;
    for (const text of [error.message, error.code, JSON.stringify(error.details ?? null), error.stack, error.text_key, JSON.stringify(error.text_args ?? null)])
      assert.ok(!String(text).includes(token), "no configuration value leaves the check");
  }
  assert.ok(!JSON.stringify(v.records).includes(token), "no configuration value in a record");
});

test("S-53 S-git-plugin-command-scope ⑤ a Git that cannot say where it keeps system and global configuration (older than 2.42) never reuses the checks", async t => {
  const old = await vetFixture(t, { gitVar: "unanswered" });
  const client = old.call();
  const first = await old.cost(() => client.run(old.diff));
  // Nothing outside the repository is read now, yet a system or global file Git would read could appear unseen: every run checks again.
  assert.ok(first > 0 && await old.cost(() => client.run(old.diff)) === first, "every run checks again when a configuration file could appear unseen");
});

test("S-53 asking where Git keeps its configuration fails without a temporary directory: that run is refused, nothing is left unhandled, and the next run asks again", async t => {
  const v = await vetFixture(t);
  const temp = path.join(v.root, "gone-tmp");
  await mkdir(temp);
  const install = createVcsInstall({
    plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69", install_id: "vet-2", project_id: "p1", programs: ["git"], tempRoot: temp, environment: { ...cleanEnv, HOME: v.home },
    directories: { async workspace() { return { path: v.repo, writable: true }; } }, process: spawnVcsProcess, assertInstall: () => {},
  });
  t.after(() => install.dispose());
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandled);
  t.after(() => { process.off("unhandledRejection", onUnhandled); });
  const bound: VcsReadCall = { project_id: "p1", origin: { kind: "background", entry: "background", actor_id: "plugin:920e5488-c8d1-41dc-a336-5bcfd3581a69", project_id: "p1" },
    check: () => {}, beforeEffect: async () => {}, open: () => true };
  const client = createVcsReadClient(install, () => bound);
  // The program is found while the directory is there; where Git keeps its configuration is first asked by the first run, after it is gone.
  assert.equal(await client.available("git"), true);
  await rm(temp, { recursive: true });
  const before = (await readdir(v.root)).length;
  await assert.rejects(() => client.run(v.diff), { code: "ENOENT" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(unhandled, [], "no rejection left unhandled");
  assert.equal((await readdir(v.root)).length, before, "nothing made in its place");
  await mkdir(temp);
  const again = await client.run(v.diff);
  assert.equal(again.exit_code, 0, again.stderr);
});

test("D8 VCS processes run without platform wall-clock timeouts and still terminate immediately on AbortSignal cancellation", async t => {
  const v = await vetFixture(t);
  const seen: VcsProcessRequest[] = [];
  const install = createVcsInstall({
    plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69", install_id: "i-d8-vcs", project_id: "p1", programs: ["git"], environment: { ...cleanEnv, HOME: v.home },
    directories: { async workspace() { return { path: v.repo, writable: true }; } },
    process: request => { seen.push(request); return spawnVcsProcess(request); },
    assertInstall: () => {},
  });
  t.after(() => install.dispose());
  const bound: VcsReadCall = { project_id: "p1", origin: { kind: "background", entry: "background", actor_id: "plugin:920e5488-c8d1-41dc-a336-5bcfd3581a69", project_id: "p1" },
    check: () => {}, beforeEffect: async () => {}, open: () => true };
  const client = createVcsReadClient(install, () => bound);
  const result = await client.run(v.diff);
  assert.equal(result.exit_code, 0, result.stderr);
  assert.ok(seen.length > 0 && seen.every(req => req.timeout_ms === undefined), "no platform 10s/120s timeout_ms is imposed on VCS probes or runs");

  // Cooperative AbortSignal cancellation still terminates a long-running child process cleanly.
  const cancel = new AbortController();
  const pending = spawnVcsProcess({
    program: process.execPath as never, argv: ["-e", "setInterval(() => {}, 1000)"], cwd: v.repo, env: {}, purpose: "run", signal: cancel.signal,
  });
  setTimeout(() => cancel.abort(new Error("user cancelled vcs")), 20);
  await assert.rejects(pending, { code: "vcs.cancelled", text_key: "common.error.cancelled" });
});

test("BL removal executor binds target and data loss to the exact approved review", async () => {
  const f = await fixture(), creator = f.writer(), directory = { workspace_id: "out" };
  const head = (await git(f.out, "rev-parse", "HEAD")).trim();
  for (const name of ["remove-approved", "remove-other"]) {
    await creator.allocate({ workspace_id: "out", name });
    const added = await creator.run({ program: "git", args: ["worktree", "add", "-b", name, name, head], directory, presets: ["no-hooks"] });
    assert.equal(added.exit_code, 0, added.stderr);
  }
  const command = (name: string, force = true) => ({ program: "git" as const, args: ["worktree", "remove", ...(force ? ["--force"] : []), "--", name], directory });
  await refused(f, () => f.writer().run(command("remove-approved")), "vcs.outside_review", "ordinary review cannot remove a tree");
  const approved = f.writer({ remove_derived: { name: "remove-approved", discard_changes: true } });
  await refused(f, () => approved.run(command("remove-other")), "vcs.outside_review", "another same-installation tree is not approved");
  const cleanOnly = f.writer({ remove_derived: { name: "remove-approved", discard_changes: false } });
  await refused(f, () => cleanOnly.run(command("remove-approved")), "vcs.outside_review", "clean removal is not approval to discard contents");
  const result = await approved.run(command("remove-approved")); assert.equal(result.exit_code, 0, result.stderr);
  const listed = await f.read.run({ program: "git", args: ["worktree", "list", "--porcelain"], directory });
  assert.ok(listed.stdout.includes("remove-other")); assert.ok(!listed.stdout.includes("remove-approved"));
  await Promise.all([creator.close(), approved.close(), cleanOnly.close()]);
});

test("PR-09 / P0-09 & 3C #6: vcs.readFile blocks credentials, allows .env.example, clamps max_bytes; mid-flight revoke aborts writes; read-only git show/diff remain permitted", async t => {
  const f = await fixture();
  const w = f.writer();
  const head = (await git(f.out, "rev-parse", "HEAD")).trim();
  const derived = await w.allocate({ workspace_id: "out", name: "pr09-creds" });
  const added = await w.run({ program: "git", args: ["worktree", "add", "-b", "molis-work/writer/pr09-creds", "pr09-creds", head], directory: { workspace_id: "out" }, presets: ["no-hooks"] });
  assert.equal(added.exit_code, 0, added.stderr);
  const inDerived = await f.read.run({ ...status, directory: derived });
  assert.equal(inDerived.exit_code, 0, inDerived.stderr);
  const checkout = await realpath(f.requests.filter(request => request.purpose === "run").at(-1)!.cwd);
  t.after(() => w.close());

  await writeFile(path.join(checkout, ".env"), "API_KEY=secret\n");
  await writeFile(path.join(checkout, ".env.production"), "TOKEN=prod\n");
  await writeFile(path.join(checkout, ".env.example"), "API_KEY=placeholder\n");
  for (const denied of [".env", ".env.production"]) {
    await assert.rejects(f.read.readFile({ directory: derived, path: denied }), (error: unknown) => {
      const err = error as ActionError;
      return err.code === "actions.forbidden" && err.details?.floor === "C-03";
    }, denied);
  }
  assert.equal((await f.read.readFile({ directory: derived, path: ".env.example" })).text, "API_KEY=placeholder\n");

  // Omitted max_bytes stays bounded by the default 8 MiB VCS_OUTPUT_LIMIT budget (L5-16).
  const oversize = Buffer.alloc(8 * 1024 * 1024 + 1, "x");
  await writeFile(path.join(checkout, "oversize.txt"), oversize);
  await assert.rejects(f.read.readFile({ directory: derived, path: "oversize.txt" }), { code: "vcs.output_too_large" });

  // 3C #6 (non-default user ruling): read-only git cat-file/diff remain permitted without blocking historical args in plugin-vcs-arguments.ts.
  const blobOid = await f.blob("a.txt");
  const shown = await f.read.run({ program: "git", args: ["cat-file", "blob", "--end-of-options", blobOid], directory: { workspace_id: "out" } });
  assert.equal(shown.exit_code, 0, shown.stderr);
  assert.equal(shown.stdout, "one\n");
  const diffed = await f.read.run({ program: "git", args: ["diff", "--no-ext-diff", "--no-textconv", "--", "a.txt"], directory: { workspace_id: "out" } });
  assert.equal(diffed.exit_code, 0, diffed.stderr);

  // Mid-flight watchInstall revocation aborts a running VCS write process and settles vcs.uncertain.
  let triggerRevoke: (() => void) | undefined;
  const revokingInstall = createVcsInstall({
    plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69", install_id: "pr09-revoke", project_id: "p1", programs: ["git"],
    directories: f.directories, tempRoot: f.temp, assertInstall: () => {},
    watchInstall: onRevoked => { triggerRevoke = onRevoked; return () => { triggerRevoke = undefined; }; },
    process: request => {
      if (request.purpose !== "run") return spawnVcsProcess(request);
      return new Promise((_, reject) => {
        const abort = () => reject(new ActionError("vcs.cancelled", "revoked mid-flight", { text_key: "common.error.cancelled" }));
        if (request.signal?.aborted) { abort(); return; }
        request.signal?.addEventListener("abort", abort, { once: true });
        setTimeout(() => triggerRevoke?.(), 10);
      });
    },
  });
  t.after(() => revokingInstall.dispose());
  const revokingWriter = createVcsWriteClient({
    install: revokingInstall, signal: new AbortController().signal, beforeEffect: async () => {}, review: review(),
  });
  t.after(() => revokingWriter.close());
  await assert.rejects(
    revokingWriter.run({ program: "git", args: ["commit", "-F", "-"], directory: { workspace_id: "out" }, stdin: "m" }),
    { code: "vcs.uncertain" },
  );
});
