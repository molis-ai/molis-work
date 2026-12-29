import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { prepareGitOperation, readGitSummary } from "@molis-ai/molis-work-plugin-git";
import { gitText } from "../plugins/native/git/dist/errors.js";
import { mountGitClientHarness, waitUntil } from "./fixtures/git-client.js";
import { workspaceContext } from "./fixtures/test-vcs.js";

for (const crossed of ["no", "later", "amended", "changed-files", "unknown"] as const) test(`Git checks the parent at execution and keeps only that operation's commit (crossed: ${crossed})`, async t => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "git-receipt-"))), workspace_id = "repo";
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } }).trim();
  t.after(() => rm(cwd, { recursive: true, force: true }));
  git("init", "-q", "-b", "main"); git("config", "user.name", "Fixture"); git("config", "user.email", "fixture@example.invalid"); git("config", "commit.gpgsign", "false");
  git("commit", "--allow-empty", "-qm", "base");

  await writeFile(join(cwd, "README.md"), "later\n"); git("add", "README.md");
  const context = workspaceContext({ workspace_id, canonical_path: cwd });
  t.after(() => context.vcs.close());
  const { revision } = await readGitSummary(context, workspace_id);
  const prepared = await prepareGitOperation(context, workspace_id, revision, { action: "commit", message: "original" });
  const writer = context.vcs.writer({ workspace_id, document: { shape: "operation", action_text: prepared.action_text, fields: prepared.fields } });
  let id = "";
  const advance = () => git("commit", "--allow-empty", "-qm", "original");
  await prepared.execute({ ...writer, async run(input) {
    if (id && crossed === "unknown") throw new Error("repository unavailable after commit");
    const result = await writer.run(input);
    if (input.args[0] === "commit") {
      id = git("rev-parse", "HEAD");
      if (crossed === "later") advance();
      if (crossed === "amended") git("commit", "--amend", "-qm", "another");
      if (crossed === "changed-files") {
        await writeFile(join(cwd, "README.md"), "other\n");
        git("commit", "--amend", "-qam", "original");
      }
    }
    return result;
  } });
  if (crossed === "no" || crossed === "unknown") advance();
  assert.ok(id);
  assert.notEqual(git("rev-parse", "HEAD"), id);
  assert.deepEqual(prepared.committed, crossed === "no" ? { id, branch: "main" } : undefined);
});

const base = "f".repeat(40), first = "a".repeat(40), second = "a".repeat(7) + "b".repeat(33);
const message = "original\n\nOne more line";
async function commit(t: TestContext, scenario: "same" | "later" | "missing" | "branch") {
  const workspace = { workspace_id: "repo", name: "Repo" };
  const items: unknown[] = [];
  let head = base, branch = "main";
  const page = mountGitClientHarness(t, (path, method, body) => {
    if (path === "/git/state") return { workspace, view: { phase: "ready", counts: { conflicts: 0, staged: head === base ? 1 : 0, changes: 0 } }, items: [], next_cursor: null, handed: [] };
    if (path === "/git/summary") return { workspace, summary: { head_commit: head, revision: head + branch, branch, staged: head === base ? [{}] : [],
      merging: false, remotes: [], conflicted: [], upstream: null, branches: ["main", "feature"] } };
    if (path === "/git/pulls") return { state: "not-connected" };
    if (path === "/git/operations") {
      if (method === "GET") return { workspace, items, next_cursor: null };
      const undo = items.length > 0, review_id = undo ? "undo" : "commit", outcome = "succeeded";
      items.unshift({ operation_id: body!.operation_id, review_id, outcome, requested_at: new Date().toISOString(), tool: undo ? "git-commit-undo" : "git-commit",
        detail_text: gitText("git.host.done-commit", { head: "aaaaaaa original" }),
        ...(!undo && scenario !== "missing" ? { committed: { id: first, branch } } : {}) });
      head = undo ? base : scenario === "later" ? second : first;
      if (scenario === "branch") branch = "feature";
      return { review_id, outcome };
    }
    assert.fail(path);
  });
  page.setVisible(true);
  await waitUntil(() => !page.q("[data-git-refresh]").disabled && !page.q("[data-git-composer]").hidden, "commit box ready");
  const input = page.q("[data-git-commit-message]");
  input.value = message; input.dispatchEvent({ type: "input" });
  page.q("[data-git-commit]").click();
  await waitUntil(() => page.q("[data-git-good]").checkVisibility(), "commit completed");
  assert.ok(page.q("[data-git-good-what]").textContent.includes("aaaaaaa original"));
  assert.equal(input.value, "");
  return { page, input, changeBranch: () => { branch = "feature"; } };
}

const shortcut = "[data-git-good-next] button";
test("undo on the original branch uses the full commit ID and restores the original words", async t => {
  const { page, input } = await commit(t, "same");
  page.q(shortcut).click();
  await waitUntil(() => input.value === message, "the commit message is back");
  assert.deepEqual(page.bodies.get("POST /git/operations")?.at(-1)?.operation, { action: "commit-undo", commit: first });
});

for (const scenario of ["later", "missing", "branch"] as const) test(`Git withholds undo if the receipt no longer identifies the tip here (${scenario})`, async t => {
  const { page } = await commit(t, scenario);
  assert.equal(page.root.querySelector(shortcut)?.textContent, undefined);
  assert.equal(page.count("POST /git/operations"), 1);
});

test("changing branches while the shortcut is visible cannot take back the same commit on another branch", async t => {
  const { page, changeBranch } = await commit(t, "same"), undo = page.q(shortcut);
  changeBranch();
  await page.fireRefresh();
  undo.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.count("POST /git/operations"), 1);
  assert.equal(undo.checkVisibility(), false);
});

for (const edit of ["same", "different", "unchanged"] as const) test(`a commit receipt clears only the original draft (${edit})`, async t => {
  const workspace = { workspace_id: "repo" }, items: unknown[] = [];
  const page = mountGitClientHarness(t, path => {
    if (path === "/git/state") return { workspace, view: { phase: "ready", counts: { conflicts: 0, staged: items.length ? 0 : 1, changes: 0 } }, items: [], next_cursor: null, handed: [] };
    if (path === "/git/summary") return { workspace, summary: { head_commit: items.length ? first : base, revision: items.length ? first : base, branch: "main",
      staged: items.length ? [] : [{}], merging: false, remotes: [], conflicted: [], upstream: null, branches: ["main"] } };
    if (path === "/git/pulls") return { state: "not-connected" };
    if (path === "/git/operations") return { workspace, items, next_cursor: null };
    assert.fail(path);
  });
  const post = "POST /git/operations", input = page.q("[data-git-commit-message]");
  const type = (value: string) => { input.value = value; input.dispatchEvent({ type: "input" }); };
  page.blocked.add(post);
  page.setVisible(true);
  await waitUntil(() => !page.q("[data-git-refresh]").disabled && input.checkVisibility(), "ready");
  type(message);
  page.q("[data-git-commit]").click();
  await waitUntil(() => page.pending.has(post), "commit in progress");
  assert.ok(input.checkVisibility() && !input.readOnly && !input.disabled);
  if (edit !== "unchanged") type("Next draft 🟢");
  if (edit === "same") { type(""); type(message); }
  const sent = page.bodies.get(post)![0]!;
  assert.deepEqual(sent.operation, { action: "commit", message });
  const record = { operation_id: sent.operation_id, review_id: "commit", outcome: "succeeded", tool: "git-commit", requested_at: new Date().toISOString() };
  items.push(record);
  page.pending.get(post)![0]!.resolve(record);
  await waitUntil(() => page.q("[data-git-good]").checkVisibility(), "receipt arrived");
  const expected = edit === "same" ? message : edit === "different" ? "Next draft 🟢" : "";
  assert.equal(input.value, expected);
  await page.fireRefresh();
  assert.equal(input.value, expected);
  assert.equal(page.count(post), 1);
});
