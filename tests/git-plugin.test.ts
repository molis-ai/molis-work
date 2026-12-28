import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import { HOST_EVENT_SOURCE, HOST_REVIEW_SETTLED_EVENT, HOST_WORKSPACE_CHANGED_EVENT, type HostReviewSettledPayload, type HostWorkspaceChangedPayload,
  type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginEventDeliveryContext, PluginEventRecord } from "@molis-ai/molis-work-contracts/platform/plugin-events";
import { CODING_RUN_UPDATED_EVENT } from "@molis-ai/molis-work-plugin-coding";
import { postChunkedJson } from "@molis-ai/molis-work-plugin-sdk/chunked-json";
import {
  GIT_PLUGIN_ID,
  createGitPlugin,
  gitActions,
  gitManifest,
  headLabel,
  mayHaveChangedFiles,
  parseGitFileChanged,
  parseGitResult,
  parsePorcelainStatus,
  prepareGitOperation,
  projectGit,
  readConflictFile,
} from "@molis-ai/molis-work-plugin-git";
import { conflictBlocks, hasConflictBlock } from "../plugins/native/git/dist/conflict-blocks.js";
import { withPageText } from "./fixtures/page-text.js";
import { addProjectFolder, setProjectDefaultFolder, setProjectFolderAccess } from "./fixtures/project-directories-http.js";
import { openTestHome } from "./fixtures/test-home.js";
import { workspaceContext } from "./fixtures/test-vcs.js";

const exec = promisify(execFile);

const NUL = String.fromCharCode(0);

function porcelain(...records: string[]): string {
  return records.join(NUL) + NUL;
}

test("分支名之外，没有提交和游离 HEAD 也各有一句看得懂的标签", () => withPageText("zh", ["git"], () => {
  assert.equal(headLabel(parsePorcelainStatus({ stdout: porcelain("## main...origin/main [ahead 2, behind 1]") }).head), "main");
  assert.match(headLabel(parsePorcelainStatus({ stdout: porcelain("## No commits yet on main") }).head), /还没有提交/);
  assert.match(headLabel({ kind: "detached", commit: "0123456789abcdef" }), /^分离的 HEAD（01234567）$/);
}));

test("有冲突时不能提交，干净时也不能", () => withPageText("zh", ["git"], () => {
  const conflicted = projectGit({
    phase: "ready",
    status: parsePorcelainStatus({ stdout: porcelain("## main", "M  a.ts", "UU b.ts") }),
  });
  assert.equal(conflicted.conflicts.length, 1);
  assert.equal(conflicted.committable, false, "冲突没解决就提交，等于记下一次没人做过的合并");

  const clean = projectGit({ phase: "ready", status: parsePorcelainStatus({ stdout: porcelain("## main") }) });
  assert.equal(clean.committable, false);
  assert.match(clean.message, /没有改动/);

  const staged = projectGit({
    phase: "ready",
    status: parsePorcelainStatus({ stdout: porcelain("## main", "M  a.ts") }),
  });
  assert.equal(staged.committable, true);
}));

test("每种起不来的情况各有各的下一步", () => withPageText("zh", ["git"], () => {
  const phases = ["waiting", "not-a-repository", "unavailable", "error"] as const;
  const recoveries = phases.map((phase) => projectGit({ phase, status: null }).recovery);
  assert.equal(new Set(recoveries).size, phases.length, "四种麻烦不该给同一句建议");
  assert.equal(recoveries.every((text) => text !== undefined), true);
  const missing = projectGit({ phase: "not-a-repository", status: null, reason: "directory_not_created" });
  assert.ok(missing.recovery);
  assert.notEqual(missing.recovery, recoveries[1], "a missing folder cannot be initialized as a repository");
}));

test("刷新后选中的行没了就不再报告它被选中", () => {
  const status = parsePorcelainStatus({ stdout: porcelain("## main", "M  a.ts") });
  assert.equal(projectGit({ phase: "ready", status, selected: ["a.ts"] }).selected?.label, "a.ts");
  assert.equal(projectGit({ phase: "ready", status, selected: ["gone.ts"] }).selected, undefined);
});


test("回执里只有 reconcile / conflict / succeeded 说明文件可能动了", () => {
  assert.equal(mayHaveChangedFiles("succeeded"), true);
  assert.equal(mayHaveChangedFiles("reconcile"), true, "说不清有没有落地，就得当成可能落地了");
  assert.equal(mayHaveChangedFiles("conflict"), true);
  assert.equal(mayHaveChangedFiles("denied"), false);
  assert.equal(mayHaveChangedFiles("cancelled"), false);
  assert.throws(
    () => parseGitResult({ workspace_id: "ws", operation_id: "op", outcome: "maybe", summary: "x" }),
    { code: "git.invalid", kind: "invalid", text_key: "common.error.invalid" },
  );
});

test("空 paths 表示“动得太多列不过来”，仍然是合法事件", () => {
  const event = parseGitFileChanged({ workspace_id: "ws-1", operation_id: "op-1", paths: [] });
  assert.deepEqual(event.paths, []);
  assert.throws(
    () => parseGitFileChanged({ workspace_id: "ws-1", operation_id: "op-1", paths: [[".."]] }),
    { code: "work.workspace.invalid_path", kind: "invalid" },
  );
});

test("Run 变更集是可选输入：没有 Coding 的项目里 Git 照样起得来", () => {
  const runPort = gitManifest.ports?.inputs.find((port) => port.port === "run-changeset");
  assert.equal(runPort?.optional, true);
  const workspacePort = gitManifest.ports?.inputs.find((port) => port.port === "workspace");
  assert.equal(workspacePort, undefined, "工作目录从当前项目设置读取，不使用输入端口");
});

test("PG061-GIT-01 Git's own pages read again after a delivery or a settled operation; a refused one moves nothing, and nothing calls Git after stop", async () => {
  // G2a: the Host's `onWorkingTreeChanged` port is gone; Git moves its own revision through `services.ui.invalidate()` (PG-061).
  // G2b: so is the Host's settlement port; a settled operation arrives as the host event `host.review.settled@1` (PG-044, S-54).
  let invalidated = 0, refusal: Error | null = null;
  const published: unknown[] = [];
  const context: PluginStartContext = { install_id: "git-invalidate", installation_generation: "1", provider_id: "git-invalidate", plugin_id: gitManifest.plugin_uuid, 
    deployment: "local", grants: gitManifest.permissions.map(item => item.permission), project_id: "project", actor_id: "web-user",
    requireGrant: () => {}, services: {
      ui: { register: () => {}, unregister: () => {}, invalidate: () => { if (refusal) throw refusal; invalidated++; } },
      events: { publish: input => { published.push(input); return { accepted: true, ref: { event_id: `event-${published.length}`, project_id: "project", sequence: published.length,
        event_type_id: input.event_type_id, type_version: input.type_version, source_plugin_id: gitManifest.plugin_uuid, source_install_id: "git-invalidate" } }; } },
    } };
  const plugin = createGitPlugin();
  assert.ok(gitManifest.events?.subscribes.some(item => item.event_type_id === HOST_REVIEW_SETTLED_EVENT && item.type_version === 1 && item.from_plugin_ids === undefined),
    "Git subscribes to the Host's settlement by type and version only");
  const contribution = await plugin.start(context);
  const record: PluginEventRecord = { event_id: "event-1", project_id: "project", sequence: 1, event_type_id: CODING_RUN_UPDATED_EVENT, type_version: 1,
    source_plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", source_install_id: "coding", payload: {}, correlation_id: null, occurred_at: new Date(0).toISOString() };
  const delivery = (beforeEffect: () => void): PluginEventDeliveryContext => ({ project_id: "project", plugin_id: gitManifest.plugin_uuid,
    install_id: context.install_id, installation_generation: "1", actor_id: `plugin:${gitManifest.plugin_uuid}`, signal: new AbortController().signal, beforeEffect });
  const stale = new Error("the subscriber's installation is no longer current");
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(invalidated, 0, "starting and idling move nothing: Git keeps no timer that calls it (BL-411)");

  await contribution.onEvent!(record, delivery(() => {}));
  assert.equal(invalidated, 1, "a Coding event makes Git's own pages read again");
  await assert.rejects(async () => contribution.onEvent!(record, delivery(() => { throw stale; })), error => error === stale);
  await contribution.onUpstreamReady!({}, { signal: new AbortController().signal, beforeEffect: () => {} });
  await assert.rejects(async () => contribution.onUpstreamReady!({}, { signal: new AbortController().signal, beforeEffect: () => { throw stale; } }), error => error === stale);
  await contribution.onUpstreamUnavailable!({ binding_id: "binding", code: "binding_removed", message: "the Run's change set is gone" });
  assert.equal(invalidated, 3, "a new or withdrawn Run change set reads again; a delivery no longer current is refused before it moves anything");

  assert.equal(published.length, 0, "only a settled operation is published");

  const settled = (payload: HostReviewSettledPayload): PluginEventRecord => ({ event_id: `host-${payload.review_id}`, project_id: "project", sequence: 0,
    event_type_id: HOST_REVIEW_SETTLED_EVENT, type_version: 1, source_plugin_id: HOST_EVENT_SOURCE, source_install_id: HOST_EVENT_SOURCE, payload,
    correlation_id: payload.review_id, occurred_at: new Date(0).toISOString() });
  await contribution.onEvent!(settled({ review_id: "review-1", kind: "git-operation", workspace_id: "ws-1", operation_id: "op-1", outcome: "unknown" }), delivery(() => {}));
  assert.deepEqual(published, [{ event_type_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69.operation-updated", type_version: 1, payload: { workspace_id: "ws-1", operation_id: "op-1", outcome: "unknown" } }],
    "a settled operation is published in Git's own shape, outcome as the Host recorded it, and nothing else of the review");
  assert.equal(invalidated, 4, "then Git's pages read again");
  await assert.rejects(async () => contribution.onEvent!(settled({ review_id: "review-2", kind: "git-index", workspace_id: "ws-1", operation_id: "op-2", outcome: "succeeded" }),
    delivery(() => { throw stale; })), error => error === stale);
  assert.deepEqual([published.length, invalidated], [1, 4], "a settlement no longer current for this activation publishes nothing and reads nothing again");
  refusal = new Error("Plugin 已停止，不能再让页面重新读取");
  await assert.rejects(async () => contribution.onEvent!(settled({ review_id: "review-3", kind: "git-index", workspace_id: "ws-1", operation_id: "op-3", outcome: "succeeded" }),
    delivery(() => {})), error => error === refusal, "a refusal reaches the Host's delivery, which reports it once and does not retry (S-54)");

  refusal = null;
  await plugin.stop!(context);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(invalidated, 4, "after stop nothing is left to call it (BL-411)");
});

test("BL-379 any person-approved workspace operation makes Git's pages read again, whoever asked; Git publishes nothing for it", async () => {
  // Coding's worktree and integration reviews settle only to Coding (S-54); the Host's broadcast reaches Git all the same.
  assert.ok(gitManifest.events?.subscribes.some(item => item.event_type_id === HOST_WORKSPACE_CHANGED_EVENT && item.type_version === 1 && item.from_plugin_ids === undefined),
    "Git subscribes to the Host's broadcast by type and version only");
  assert.ok(gitManifest.permissions.some(item => item.permission === "workspace:read"), "and declares the permission it is broadcast under");
  let invalidated = 0;
  const published: unknown[] = [];
  const context: PluginStartContext = { install_id: "git-changed", installation_generation: "1", provider_id: "git-changed", plugin_id: gitManifest.plugin_uuid, 
    deployment: "local", grants: gitManifest.permissions.map(item => item.permission), project_id: "project", actor_id: "web-user",
    requireGrant: () => {}, services: {
      ui: { register: () => {}, unregister: () => {}, invalidate: () => { invalidated++; } },
      events: { publish: input => { published.push(input); throw new Error("Git publishes nothing for a workspace change"); } },
    } };
  const plugin = createGitPlugin(), contribution = await plugin.start(context);
  const payload: HostWorkspaceChangedPayload = { workspace_id: "ws-1", cause: "plugin-operation" };
  const record: PluginEventRecord = { event_id: "host-changed-1", project_id: "project", sequence: 0, event_type_id: HOST_WORKSPACE_CHANGED_EVENT, type_version: 1,
    source_plugin_id: HOST_EVENT_SOURCE, source_install_id: HOST_EVENT_SOURCE, payload, correlation_id: null, occurred_at: new Date(0).toISOString() };
  const delivery = (beforeEffect: () => void): PluginEventDeliveryContext => ({ project_id: "project", plugin_id: gitManifest.plugin_uuid,
    install_id: context.install_id, installation_generation: "1", actor_id: `plugin:${gitManifest.plugin_uuid}`, signal: new AbortController().signal, beforeEffect });
  await contribution.onEvent!(record, delivery(() => {}));
  assert.deepEqual([invalidated, published.length], [1, 0], "Git's pages read again; nothing of the operation is Git's to publish");
  const stale = new Error("the subscriber's installation is no longer current");
  await assert.rejects(async () => contribution.onEvent!(record, delivery(() => { throw stale; })), error => error === stale);
  assert.equal(invalidated, 1, "a delivery no longer current moves nothing");
  await plugin.stop!(context);
});

async function seedConflictRepo(root: string, fileName = "one.txt", ours = "current one.txt\n", theirs = "incoming one.txt\n") {
  const git = (...args: string[]) => exec("git", args, { cwd: root });
  await git("init", "-q", "-b", "main");
  await git("config", "user.name", "Fixture");
  await git("config", "user.email", "fixture@example.invalid");
  await writeFile(join(root, fileName), "base\n");
  await git("add", fileName);
  await git("commit", "-qm", "base");
  await git("checkout", "-qb", "incoming");
  await writeFile(join(root, fileName), theirs);
  await git("add", fileName);
  await git("commit", "-qm", "incoming");
  await git("checkout", "-q", "main");
  await writeFile(join(root, fileName), ours);
  await git("add", fileName);
  await git("commit", "-qm", "main");
  await assert.rejects(git("merge", "incoming"), { code: 1 });
}

test("F-plugins-rest-w2-12: conflict parser preserves 8+ equals lines inside ours, recognizes tab-separated markers, and resolve validation matches", async t => {
  const conflictWithRule = [
    "<<<<<<< HEAD",
    "Heading",
    "==========",
    "ours body",
    "=======",
    "theirs body",
    ">>>>>>> incoming",
    "",
  ].join("\n");
  const blocks = conflictBlocks(conflictWithRule);
  assert.equal(blocks.length, 1);
  assert.deepEqual(blocks[0]!.ours, ["Heading", "==========", "ours body"]);
  assert.deepEqual(blocks[0]!.theirs, ["theirs body"]);
  assert.equal(hasConflictBlock(conflictWithRule), true);

  // Applying "pick ours" keeps the 10-equals line intact and leaves zero conflict blocks.
  const lines = conflictWithRule.split("\n");
  lines.splice(blocks[0]!.start, blocks[0]!.end - blocks[0]!.start + 1, ...blocks[0]!.ours);
  const pickedOurs = lines.join("\n");
  assert.equal(pickedOurs, "Heading\n==========\nours body\n");
  assert.equal(hasConflictBlock(pickedOurs), false, "10-equals line is not a conflict marker");

  // Lone marker-shaped line is ordinary content; complete block with tab-delimited divider still blocks resolution.
  assert.deepEqual(conflictBlocks("=======\t\n"), []);
  assert.equal(hasConflictBlock("=======\t\n"), false);
  const tabbed = ["<<<<<<< HEAD", "ours", "=======\t", "theirs", ">>>>>>> incoming", ""].join("\n");
  assert.equal(conflictBlocks(tabbed).length, 1);
  assert.deepEqual(conflictBlocks(tabbed)[0]!.ours, ["ours"]);
  assert.deepEqual(conflictBlocks(tabbed)[0]!.theirs, ["theirs"]);
  assert.equal(hasConflictBlock(tabbed), true, "tab after 7 equals inside a conflict block is recognized");

  const wide = [
    "<<<<<<<<<<< HEAD", "ours", "<<<<<<< example", "||||||||||| parent", "base", "===========", "theirs", ">>>>>>>>>>> incoming",
  ].join("\n");
  assert.deepEqual(conflictBlocks(wide), [
    { start: 0, end: 7, ours: ["ours", "<<<<<<< example"], base: ["base"], theirs: ["theirs"] },
  ]);
  assert.equal(hasConflictBlock(wide.replace("===========", "=======")), false, "a mismatched divider cannot close the block");
  assert.equal(hasConflictBlock("< example\n" + tabbed), true, "a stray opener does not mask the next complete block");

  // Verify backend readConflictFile + prepareGitOperation enforce the exact same parser contract on a real conflict repo.
  const root = await realpath(await mkdtemp(join(tmpdir(), "git-conflict-parser-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await seedConflictRepo(root, "note.txt", "Heading\n==========\nours body\n", "theirs body\n");
  const workspace = { workspace_id: "ws-parser", canonical_path: root };
  const context = workspaceContext(workspace);
  const read = await readConflictFile(context, workspace.workspace_id, "note.txt");
  assert.equal(read.outcome, "conflict-file");
  assert.equal(read.conflicts, 1);
  await prepareGitOperation(context, workspace.workspace_id, read.revision, { action: "resolve", path: "note.txt", content: pickedOurs });
  await prepareGitOperation(context, workspace.workspace_id, read.revision, { action: "resolve", path: "note.txt", content: "=======\t\n" });
  for (const content of [tabbed, wide]) {
    await assert.rejects(
      prepareGitOperation(context, workspace.workspace_id, read.revision, { action: "resolve", path: "note.txt", content }),
      { code: "git.invalid", text_key: "git.error.resolution-has-markers" },
    );
  }
});

test("QEA-34: read-only conflict directory refuses resolve without writing, and after becoming writable requires disk reload before approving a resolution", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Read-only conflict reload", [builtinPluginUuid("git")]);
  const root = join(home.home, "conflict-repo");
  const other = join(home.home, "other-output");
  await mkdir(root);
  await mkdir(other);
  await seedConflictRepo(root, "one.txt");
  const unchanged = "原有正文🟢\n".repeat(150_000);
  const conflicted = await readFile(join(root, "one.txt"), "utf8");
  await writeFile(join(root, "one.txt"), unchanged + conflicted);
  await exec("git", ["init", "-q", "-b", "other-output", other]);

  await setProjectDefaultFolder(home.web, project.project_id, other);
  const ws = await addProjectFolder(home.web, project.project_id, root, "read");
  const gitApi = `/projects/${encodeURIComponent(project.project_id)}/api/plugins/${GIT_PLUGIN_ID}`;

  // 1. Read-only folder still allows reading the conflict file and its revision.
  const initial = await home.web.get<{ outcome: string; text: string; revision: string }>(
    `${gitApi}/conflict?workspace_id=${encodeURIComponent(ws.workspace_id)}&path=one.txt`,
  );
  assert.equal(initial.outcome, "conflict-file");
  const original = await readFile(join(root, "one.txt"), "utf8");
  assert.ok(Buffer.byteLength(original) > 2_000_000);
  assert.ok(initial.text === original, "the conflict page receives the entire file already on disk");

  // 2. Resolving in a read-only folder is refused with projects.directory_read_only, leaves disk intact, and creates no review.
  const resolution = "Resolution against the old file\n";
  await assert.rejects(
    home.web.post(`${gitApi}/operations`, {
      workspace_id: ws.workspace_id,
      operation_id: randomUUID(),
      revision: initial.revision,
      operation: { action: "resolve", path: "one.txt", content: resolution },
    }),
    { status: 403, code: "projects.directory_read_only" },
  );
  assert.equal(await readFile(join(root, "one.txt"), "utf8"), original, "read-only refusal writes no file");
  const pendingAfterRefusal = await home.web.get<{ reviews: Array<{ request: { operation?: { kind: string } } }> }>(
    `/projects/${encodeURIComponent(project.project_id)}/api/agent/reviews?status=pending`,
  );
  assert.equal(pendingAfterRefusal.reviews.filter(row => row.request.operation?.kind === "git-operation").length, 0);

  // 3. External edit lands while changing directory permissions to read-write.
  const changed = original.replace("current one.txt", "edited while changing directory permissions");
  await writeFile(join(root, "one.txt"), changed);
  await setProjectFolderAccess(home.web, project.project_id, root, "read_write");

  // 4. Resubmitting with the old revision is refused; the caller must reload current disk first.
  await assert.rejects(
    home.web.post(`${gitApi}/operations`, {
      workspace_id: ws.workspace_id,
      operation_id: randomUUID(),
      revision: initial.revision,
      operation: { action: "resolve", path: "one.txt", content: resolution },
    }),
    { status: 409, code: "git.changed" },
    "old conflict revision must be refused after disk content changed",
  );
  assert.equal(await readFile(join(root, "one.txt"), "utf8"), changed);
  const pendingAfterStale = await home.web.get<{ reviews: Array<{ request: { operation?: { kind: string } } }> }>(
    `/projects/${encodeURIComponent(project.project_id)}/api/agent/reviews?status=pending`,
  );
  assert.equal(pendingAfterStale.reviews.filter(row => row.request.operation?.kind === "git-operation").length, 0);

  // 5. Reloading conflict from disk returns the updated text & revision; preparing and approving against it writes the resolution.
  const reloaded = await home.web.get<{ outcome: string; text: string; revision: string }>(
    `${gitApi}/conflict?workspace_id=${encodeURIComponent(ws.workspace_id)}&path=one.txt`,
  );
  assert.equal(reloaded.outcome, "conflict-file");
  assert.equal(reloaded.text, changed);
  assert.notEqual(reloaded.revision, initial.revision);

  const largeResolution = "保留🟢\t原文\r\n".repeat(120_000) + "exact tail without a final newline";
  const pendingPath = `/projects/${encodeURIComponent(project.project_id)}/api/agent/reviews?status=pending`;
  let uploads = 0;
  const prepared = await postChunkedJson({
    workspace_id: ws.workspace_id,
    operation_id: randomUUID(),
    revision: reloaded.revision,
    operation: { action: "resolve", path: "one.txt", content: largeResolution },
  }, async body => {
    const reply = await home.web.post<{ review_id: string }>(`${gitApi}/operations`, body);
    if (++uploads === 1) {
      assert.equal(reply.review_id, undefined);
      assert.equal((await home.web.get<{ reviews: unknown[] }>(pendingPath)).reviews.length, 0);
      await assert.rejects(home.web.post(`${gitApi}/operations`, {
        chunked_json: { id: randomUUID(), offset: 0, text: "{", final: false },
      }), { status: 409, code: "actions.conflict" }, "another tab cannot reset the active upload");
    }
    return reply;
  });
  assert.ok(uploads > 1);
  assert.ok(prepared.review_id);
  const pending = await home.web.get<{ reviews: Array<{ request: { review_id: string; reference: { version: string } } }> }>(
    `/projects/${encodeURIComponent(project.project_id)}/api/agent/reviews?status=pending`,
  );
  const review = pending.reviews.find(row => row.request.review_id === prepared.review_id);
  assert.ok(review);
  const decided = await home.web.post<{ receipt: { effect_settled: boolean } }>(
    `/projects/${encodeURIComponent(project.project_id)}/api/agent/reviews/decide`,
    { review_id: prepared.review_id, version: review.request.reference.version, decision: "approve" },
  );
  assert.equal(decided.receipt.effect_settled, true);
  assert.ok(await readFile(join(root, "one.txt"), "utf8") === largeResolution, "approval writes the entire reassembled resolution byte for byte");
});

test("Git missing local VCS or review services report actions.unavailable without connector reconnect recovery", async () => {
  const defaultDir = {
    workspace_id: "ws-default",
    display_name: "repo",
    default: true,
    access: "read_write",
    state: "ok",
  };
  const context: PluginStartContext = {
    install_id: "git-unavailable-check",
    installation_generation: "1",
    provider_id: "git-unavailable-check",
    plugin_id: gitManifest.plugin_uuid,
    deployment: "local",
    grants: gitManifest.permissions.map((item) => item.permission),
    project_id: "project",
    actor_id: "web-user",
    requireGrant: () => {},
    services: {
      ui: { register: () => {}, unregister: () => {}, invalidate: () => {} },
      actions: {
        availability: () => ({ available: true }),
        invoke: async () => ({ directories: [defaultDir] }),
      } as never,
      storage: { get: () => null, set: () => {}, delete: () => {} } as never,
    },
  };
  const contribution = await createGitPlugin().start(context);
  const caller = {
    actor_id: "web-user", project_id: "project", audience: "plugin",
    principal: { kind: "plugin", plugin_id: GIT_PLUGIN_ID, install_id: "caller" },
    permissions: [], signal: new AbortController().signal, beforeEffect: async () => {},
  } as never;

  const opsHandler = contribution.actions?.find((binding) => binding.capability_id === gitActions.operations.capability_id);
  assert.ok(opsHandler);
  await assert.rejects(
    async () => opsHandler.handle(caller, { workspace_id: "ws-default" }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, "actions.unavailable");
      assert.equal((error as { text_key?: string }).text_key, "common.error.unavailable");
      assert.equal((error as { recovery?: string }).recovery, undefined, "missing local review service must not offer reconnect");
      return true;
    },
  );

  const integrationHandler = contribution.actions?.find((binding) => binding.capability_id === gitActions.integrationRead.capability_id);
  assert.ok(integrationHandler);
  await assert.rejects(
    async () => integrationHandler.handle(caller, { session_id: "s1", run_id: "r1" }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, "actions.unavailable");
      assert.equal((error as { text_key?: string }).text_key, "common.error.unavailable");
      assert.equal((error as { recovery?: string }).recovery, undefined, "missing local VCS service must not offer reconnect");
      return true;
    },
  );
});

test("Git POST /operations route dispatches remote operations to git.prepare-remote-operation and local operations to git.prepare-operation", async () => {
  const invoked: Array<{ capability_id: string; action: unknown }> = [];
  const context: PluginStartContext = {
    install_id: "git-route-split",
    installation_generation: "1",
    provider_id: "git-route-split",
    plugin_id: gitManifest.plugin_uuid,
    deployment: "local",
    grants: gitManifest.permissions.map((item) => item.permission),
    project_id: "project",
    actor_id: "web-user",
    requireGrant: () => {},
    services: {
      ui: { register: () => {}, unregister: () => {}, invalidate: () => {} },
      actions: {
        availability: () => ({ available: true }),
        invoke: async (definition: { capability_id: string }, input: { operation?: { action?: unknown } }) => {
          invoked.push({ capability_id: definition.capability_id, action: input?.operation?.action });
          return { review_id: `rev-${invoked.length}` };
        },
      } as never,
      storage: { get: () => null, set: () => {}, delete: () => {} } as never,
    },
  };
  const contribution = await createGitPlugin().start(context);
  const route = contribution.routes?.find((entry) => entry.route_id === gitActions.prepareOperation.capability_id);
  assert.ok(route);
  const send = (action: string) => route.handle({
    method: "POST",
    pathname: "/operations",
    params: {},
    query: {},
    actor_id: "web-user",
    body: { workspace_id: "ws-1", operation_id: "op-route-1234", revision: "rev-1", operation: { action } },
  } as never);

  for (const action of ["push", "pull", "commit-push", "commit", "branch-create", "merge"]) {
    const response = await send(action);
    assert.equal(response.status, 200, action);
  }
  assert.deepEqual(invoked, [
    { capability_id: "git.prepare-remote-operation", action: "push" },
    { capability_id: "git.prepare-remote-operation", action: "pull" },
    { capability_id: "git.prepare-remote-operation", action: "commit-push" },
    { capability_id: "git.prepare-operation", action: "commit" },
    { capability_id: "git.prepare-operation", action: "branch-create" },
    { capability_id: "git.prepare-operation", action: "merge" },
  ]);
});
