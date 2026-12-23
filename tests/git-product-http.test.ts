import { pageText } from "./fixtures/page-text.js";
import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, rm, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { changeProjectDirectories, directoriesWebOf, setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { prepareGitIndex } from "@molis-ai/molis-work-plugin-git";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { workspaceContext } from "./fixtures/test-vcs.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
const exec = promisify(execFile);

test("Git formal routes select the current grant, publish exact staged/worktree diffs and retain fixed history across restart", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "git-product-")), directory = path.join(root, "repo");
  await new MolisWorkLocalHost({ homeDirectory: root, completeText: null }).close();
  await mkdir(directory);
  const git = (...args: string[]) => exec("git", args, { cwd: directory });
  const token = "git-product-control-token-0123456789abcdef";
  let server: ReturnType<typeof createMolisWorkWebServer>, origin = "";
  async function start() { server = createMolisWorkWebServer({ homeDirectory: root, controlToken: token }); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); const address = server.address(); assert.ok(address && typeof address === "object"); origin = `http://127.0.0.1:${address.port}`; }
  const close = () => new Promise<void>(resolve => server.close(() => resolve()));
  async function request(url: string, method = "GET", body?: unknown, authorized = true) {
    const response = await fetch(origin + url, { method, headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), ...(authorized ? { "x-molis-work-control-token": token } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  }
  // A request the current state cannot honour is the caller's mistake: 400, and the body names the owner's code (the route answers by kind, not by message).
  const refused = (response: { status: number; body: { code?: string } }, code: string, message?: string) => assert.deepEqual([response.status, response.body.code], [400, code], message ?? JSON.stringify(response.body));
  // A folder the project does not have (another project's, or one that left this project) is unavailable in Git's own words (batch 109:
  // `git.workspace_unavailable`, as a review's folder is), and the refusal says the folder is no longer in the project.
  const leftProject = (response: { status: number; body: { code?: string; error?: string; text_key?: string } }, message?: string) => {
    assert.deepEqual([response.status, response.body.code], [503, "git.workspace_unavailable"], message ?? JSON.stringify(response.body));
    assert.equal(response.body.text_key, "git.error.workspace-revoked");
    assert.equal(response.body.error, pageText("zh", "git")("git.error.workspace-revoked"), "the refusal says the folder has left the project");
  };
  try {
    await git("init", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
    await writeFile(path.join(directory, "note"), "base\n"); await git("add", "."); await git("commit", "-m", "base");
    await git("config", "core.filemode", "true");
    await chmod(path.join(directory, "note"), 0o755);
    await writeFile(path.join(directory, "note"), "staged\n"); await git("add", "."); await writeFile(path.join(directory, "note"), "working\n");
    await chmod(path.join(directory, "note"), 0o644);
    await start(); const projects: string[] = [];
    for (const display_name of ["Git A", "Git B"]) { const created = await request("/api/settings/projects", "POST", { display_name, user_confirmed: true }); assert.equal(created.status, 201); projects.push(created.body.project.project_id);
      // Coding brings Git (`enable_with`); Diff is enabled on its own: no plugin reaches another through it (S-72, C-10).
      for (const plugin_id of ["coding", "diff"].map(builtinPluginUuid)) assert.equal((await request(`/api/settings/projects/${projects.at(-1)}/plugins`, "POST", { plugin_id, expected_revision: await projectPluginRevisionAt(origin, projects.at(-1)!) })).status, 200); }
    const api = (plugin: string, suffix: string, project = projects[0]) => `/projects/${project}/api/plugins/${builtinPluginUuid(plugin)}${suffix}`;
    // Git shows and stages in the project's output, set in its settings as the person does (SSC-15, SSC-17).
    const web = directoriesWebOf(request);
    const ws = (await setProjectDefaultFolder(web, projects[0], directory)).workspace_id;
    const state = await request(api("git", "/state")); assert.equal(state.status, 200, JSON.stringify(state));
    assert.equal(state.body.view.phase, "ready"); assert.deepEqual(state.body.items.map((row: { kind: string; path: string[] }) => [row.kind, row.path]), [["staged", ["note"]], ["changes", ["note"]]]);
    const firstChange = (await request(api("git", "/state?page_size=1"))).body;
    assert.deepEqual(firstChange.items, state.body.items.slice(0, 1));
    assert.equal(typeof firstChange.next_cursor, "string");
    const lastChange = (await request(api("git", "/state?page_size=1&cursor=" + encodeURIComponent(firstChange.next_cursor)))).body;
    assert.deepEqual(lastChange.items, state.body.items.slice(1));
    assert.equal(lastChange.next_cursor, null);
    assert.ok(!JSON.stringify(state.body).includes(directory));
    const input = { workspace_id: ws, path: ["note"], side: "index" };
    assert.equal((await request(api("git", "/diff"), "POST", input, false)).status, 403);
    leftProject(await request(api("git", "/diff", projects[1]), "POST", input));
    refused(await request(api("git", "/diff"), "POST", { ...input, path: ["..", "elsewhere"] }), "work.workspace.invalid_path");
    const staged = await request(api("git", "/diff"), "POST", input); assert.equal(staged.status, 200, JSON.stringify(staged));
    assert.equal(staged.body.result.before, "base\n"); assert.equal(staged.body.result.after, "staged\n");
    const fixedPath = (ref: any) => "/state?version_uuid=" + encodeURIComponent(ref.version_uuid);
    const fixed = staged.body.selected.reference, stagedView = await request(api("diff", fixedPath(fixed)));
    assert.equal(stagedView.status, 200, JSON.stringify(stagedView.body)); assert.equal(stagedView.body.view.group, "git-change-set");
    assert.ok(stagedView.body.view.rows.some((row: { text: string }) => row.text === "staged"));
    assert.equal(staged.body.selected.changed_mode, "100755");
    assert.deepEqual(stagedView.body.view.metadata_changes, ["文件权限：新增执行权限（100644 → 100755）"]);
    refused(await request(api("diff", fixedPath(fixed), projects[1])), "diff.invalid");
    const working = await request(api("git", "/diff"), "POST", { ...input, side: "worktree" });
    assert.equal(working.body.result.before, "staged\n"); assert.equal(working.body.result.after, "working\n");
    assert.equal(working.body.selected.changed_mode, "100644");
    assert.deepEqual((await request(api("diff", fixedPath(working.body.selected.reference)))).body.view.metadata_changes, ["文件权限：移除执行权限（100755 → 100644）"]);
    await writeFile(path.join(directory, "note"), "newer\n");
    assert.deepEqual((await request(api("diff", fixedPath(fixed)))).body, stagedView.body, "new reads and disk edits cannot mutate a fixed diff");
    await close(); await start();
    assert.deepEqual((await request(api("git", "/state"))).body.selected, working.body.selected);
    assert.deepEqual((await request(api("diff", fixedPath(fixed)))).body, stagedView.body);
    const reviews = (suffix: string, project = projects[0]) => `/projects/${project}/api/agent/reviews${suffix}`;
    const versions = new Map<string, string>();
    const prepare = async (action: "stage" | "unstage") => {
      const selected = await request(api("git", "/diff"), "POST", { ...input, side: action === "stage" ? "worktree" : "index" });
      assert.equal(selected.body.result.outcome, "diff", JSON.stringify(selected));
      const prepared = await request(api("git", "/prepare-index"), "POST", { workspace_id: input.workspace_id, files: [{ path: input.path, revision: selected.body.result.revision }], action, operation_id: randomUUID() });
      assert.equal(prepared.status, 200, JSON.stringify(prepared));
      const listed = await request(reviews("?status=pending"));
      const presented = (listed.body.reviews as { request: import("@molis-ai/molis-work-contracts/services/agent-host").AgentReviewRequest }[]).find(row => row.request.review_id === prepared.body.review_id)!.request;
      versions.set(presented.review_id, presented.reference.version);
      return presented.review_id;
    };
    const decide = (review_id: string, decision = "approve") => request(reviews("/decide"), "POST", { review_id, version: versions.get(review_id)!, decision });
    const staleReview = await prepare("stage");
    assert.equal((await git("show", ":note")).stdout, "staged\n", "preparation must not stage anything");
    assert.equal((await request(reviews("/recovery"), "POST", { review_id: staleReview, action: "refresh" }, false)).status, 403);
    assert.equal((await request(reviews("/recovery?review_id=" + encodeURIComponent(staleReview), projects[1]))).status, 404);
    const observation = await request(reviews("/recovery?review_id=" + encodeURIComponent(staleReview)));
    assert.equal(observation.status, 200, JSON.stringify(observation));
    assert.equal(observation.body.view.observation.matches_before, true); assert.equal(observation.body.view.can_confirm_not_happened, false, "active wait cannot be resolved as not happened");
    assert.equal((await request(reviews("/recovery"), "POST", { review_id: staleReview, action: "not-happened", confirmed: true, revision: observation.body.view.observation.revision, reason: "cannot confirm an active wait" })).status, 409);
    const saveResult = (review_id: string, extra = {}) => request(api("git", "/results"), "POST", { workspace_id: ws, review_id, ...extra });
    const pendingResult = await saveResult(staleReview);
    refused(pendingResult, "git.invalid", "pending is not a fixed execution result");
    assert.equal(pendingResult.body.text_key, "git.error.result-not-settled");
    assert.equal((await request(api("git", "/results"))).body.items.length, 0);
    const pendingRows = await request(reviews("?workspace_id=" + ws));
    assert.equal(pendingRows.body.reviews.length, 1); assert.equal(pendingRows.body.reviews[0].request.run, null); assert.match(pendingRows.body.html, /批准后的暂存内容/);
    assert.equal((await request(reviews("/decide", projects[1]), "POST", { review_id: staleReview, version: versions.get(staleReview)!, decision: "approve" })).status, 404);
    assert.equal((await request(reviews("?session_id=unrelated"))).body.reviews.length, 0);
    // The receipt keeps only a string. Compare it with the same review check's actual refusal, identified by code and key.
    const context = workspaceContext({ workspace_id: ws, canonical_path: directory });
    t.after(() => context.vcs.close());
    const { revision } = (await request(api("git", "/state"))).body.selected;
    const review = await prepareGitIndex(context, { workspace_id: ws, files: [{ path: input.path, revision }], action: "stage" });
    await writeFile(path.join(directory, "note"), "changed after review\n");
    const staleResult = await decide(staleReview); assert.equal(staleResult.status, 200); assert.equal(staleResult.body.receipt.effect_settled, false);
    const zh = pageText("zh");
    // Git's own key is readable only inside Git's call, so the receipt keeps no words of it and says what the record knows: not run, and
    // not retried — never a kind's generic "try again".
    assert.deepEqual(staleResult.body.receipt.effect_error?.text, { owner: "workbench", key: "workbench.prologue.error.not-run" });
    await assert.rejects(review.check(), (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "git.changed");
      assert.equal(error.text_key, "git.error.index.changed-during-review");
      return true;
    });
    assert.equal((await git("show", ":note")).stdout, "staged\n");
    const lockedReview = await prepare("stage");
    const indexLock = path.join(directory, ".git", "index.lock");
    await writeFile(indexLock, "another Git operation");
    const lockedResult = await decide(lockedReview);
    assert.equal(lockedResult.body.receipt.effect_settled, false);
    // The platform's `publishIndex` takes the index lock and refuses an index another writer holds (`vcs.index_locked`, 109-2).
    assert.deepEqual(lockedResult.body.receipt.effect_error?.text, { owner: "workbench", key: "workbench.prologue.error.index-busy" });
    assert.equal((await git("show", ":note")).stdout, "staged\n", "the other writer's lock kept the index unchanged");
    await rm(indexLock);
    const rejected = await prepare("stage"); assert.equal((await decide(rejected, "reject")).body.receipt.status, "rejected");
    assert.equal((await git("show", ":note")).stdout, "staged\n");
    const firstResults = (await request(api("git", "/results?page_size=1"))).body;
    assert.equal(firstResults.items[0].result.review.review_id, rejected);
    assert.equal(typeof firstResults.next_cursor, "string");
    const approved = await prepare("stage"); const applied = await decide(approved);
    assert.equal(applied.status, 200, JSON.stringify(applied)); assert.equal(applied.body.receipt.effect_settled, true, JSON.stringify(applied));
    assert.equal((await git("show", ":note")).stdout, "changed after review\n");
    const olderResults = (await request(api("git", "/results?cursor=" + encodeURIComponent(firstResults.next_cursor)))).body;
    assert.deepEqual(olderResults.items.map((row: { result: { review: { review_id: string } } }) => row.result.review.review_id), [lockedReview, staleReview],
      "a new settlement ahead of the cursor neither repeats the previous result nor skips one");
    assert.equal(olderResults.next_cursor, null);
    const oldest = (await request(api("git", "/results?review_id=" + encodeURIComponent(staleReview)))).body;
    assert.deepEqual(oldest.items, olderResults.items.slice(-1));
    assert.equal(oldest.next_cursor, null);
    assert.equal((await decide(approved)).status, 409, "one decision cannot stage twice");
    assert.equal((await request(api("git", "/results"), "POST", { workspace_id: ws, review_id: approved }, false)).status, 403);
    leftProject(await request(api("git", "/results", projects[1]), "POST", { workspace_id: ws, review_id: approved }));
    // W1-b: outcome fields are not the caller's to give, so they are dropped before the handler and the result kept is the Host's own record.
    const forgedResult = await saveResult(approved, { outcome: "failed", summary: "forged", result: { outcome: "denied" } });
    assert.equal(forgedResult.status, 200, JSON.stringify(forgedResult));
    assert.equal(forgedResult.body.result.outcome, "succeeded");
    assert.doesNotMatch(JSON.stringify(forgedResult.body), /forged|denied/u);
    const savedResult = await saveResult(approved);
    assert.equal(savedResult.status, 200, JSON.stringify(savedResult));
    assert.deepEqual(savedResult.body, forgedResult.body, "the same fixed version as a call without them");
    assert.equal(savedResult.body.result.outcome, "succeeded"); assert.equal(savedResult.body.result.review.review_id, approved);
    assert.deepEqual(savedResult.body.result.review.paths, ["note"]); assert.equal(savedResult.body.result.review.decided_by, "web-user");
    assert.deepEqual((await saveResult(approved)).body, savedResult.body, "retry reuses the fixed version");
    const savedFailure = await saveResult(staleReview); assert.equal(savedFailure.body.result.outcome, "failed"); assert.deepEqual(savedFailure.body.result.review.failure,
      { code: staleResult.body.receipt.effect_error.code, text: { literal: zh("workbench.prologue.error.not-run") } }, "the plugin gets the platform's words already read, which its page can show");
    assert.notDeepEqual(savedFailure.body.reference, savedResult.body.reference);
    const concurrent = await Promise.all([saveResult(rejected), saveResult(rejected)]);
    assert.equal(concurrent[0].status, 200); assert.deepEqual(concurrent[0].body, concurrent[1].body);
    assert.equal(concurrent[0].body.result.outcome, "denied");
    assert.equal((await git("show", ":note")).stdout, "changed after review\n", "saving results never executes Git");
    const interrupted = await prepare("unstage"); await close(); await start();
    assert.deepEqual((await saveResult(approved)).body, savedResult.body, "fixed result survives restart and another output publication");
    const restoredResults = (await request(api("git", "/results"))).body.items;
    assert.deepEqual(restoredResults.find((item: any) => item.result.review.review_id === approved).saved, savedResult.body);
    const history = (await request(reviews("?workspace_id=" + ws))).body.reviews;
    assert.deepEqual(history.find((row: any) => row.request.review_id === staleReview).receipt.effect_error, staleResult.body.receipt.effect_error, "restart preserves the original refusal reason, not only its failed classification");
    assert.deepEqual(history.find((row: any) => row.request.review_id === lockedReview).receipt.effect_error, lockedResult.body.receipt.effect_error, "restart also preserves a failure reported by the dispatched operation");
    assert.equal((await decide(lockedReview)).status, 409, "restoring diagnostic text never grants permission to retry");
    assert.ok(history.every((row: any) => !("failure_reason" in row.receipt)), "private diagnostic storage is projected only through the existing receipt contract");
    assert.equal(history.find((row: any) => row.request.review_id === approved).receipt.effect_settled, true);
    assert.equal(history.find((row: any) => row.request.review_id === interrupted).receipt.status, "cancelled");
    assert.equal((await decide(interrupted)).status, 409);
    assert.equal((await git("show", ":note")).stdout, "changed after review\n", "restart never dispatches an old approval waiter");
    const undo = await prepare("unstage"); assert.equal((await decide(undo)).body.receipt.effect_settled, true);
    assert.equal((await git("show", ":note")).stdout, "base\n"); assert.equal((await git("diff", "--numstat")).stdout.trim().length > 0, true, "unstaging preserves disk edits");
    const authorizationChanged = await prepare("stage");
    // The person sets the default back to the default location (the repository stays linked) and then removes the repository from the project.
    await changeProjectDirectories(web, projects[0], "set_default", { default_output: true });
    const moved = await changeProjectDirectories(web, projects[0], "remove", { workspace_id: ws });
    assert.equal(moved.directories.some(item => item.workspace_id === ws), false, JSON.stringify(moved));
    assert.equal((await decide(authorizationChanged)).body.receipt.effect_settled, false);
    assert.equal((await git("show", ":note")).stdout, "base\n");
    leftProject(await saveResult(approved), "leaving the project prevents further result publication");
    leftProject(await request(api("git", "/diff"), "POST", input));
  } finally { if (server!) await close(); await rm(root, { recursive: true, force: true }); }
});
