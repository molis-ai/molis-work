import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { PullDetail, PullSummary, PullTalk } from "../plugins/native/git/dist/schemas.js";
import { mountGitClientHarness, waitUntil } from "./fixtures/git-client.js";
import { pageText } from "./fixtures/page-text.js";

const workspace = { workspace_id: "repo", name: "Shop" };
const stamp = "2026-12-23T01:00:00Z";
const pull: PullSummary = {
  id: "PR_18", number: 18, title: "Pickup hours", url: "https://example.invalid/shop/pull/18", state: "open", draft: false, updated_at: stamp, merged_at: null,
  author: "linwan", mine: true, head: "pickup", head_sha: "b".repeat(40), base: "main", from_fork: false, mergeable: "mergeable", merge_state: "blocked",
  review: "none", review_requested: false, reviewed_sha: null, open_threads: 0, checks: { total: 1, passed: 0, failed: 1, running: 0, skipped: 0 },
  checks_unreadable: false, here: false, can_merge: false, standing: { turn: "you", state: "failed" },
};
const file = { path: "src/order.ts", change: "modified", additions: 3, deletions: 2 };
const check = { id: "k1", name: "checkout", state: "failed" as const };
const detail: PullDetail = {
  ...pull, viewer: "linwan", body: "", hidden: [], labels: [], head_repository: "corner/shop", additions: 3, deletions: 2, files_total: 1, files: [file], rules: [],
  reviewers: [], commits_total: 1, commits: [{ sha: pull.head_sha, title: "one", at: stamp, signature: "none" }], checks_total: 1,
  check_rows: [{ ...check, kind: "run", required: true, seconds: 72, url: null, note: null, job_id: 9001 }],
  deployments: [], merge_methods: ["squash"], read_at: stamp,
};
const talk: PullTalk = {
  head_sha: pull.head_sha, read_at: null, threads: [], reviews: [], more: false, cut: false,
  comments: [{ id: "c1", handled: false, body: "Closed by then.", hidden: [], url: null, at: stamp, author: "li", bot: false, mine: false, edited_at: null, edited_by: null, outside: false, note: null }],
};

async function frame(t: TestContext, locale: "zh" | "ja" | "en" = "zh", source: Partial<Pick<PullDetail, "head_repository" | "from_fork" | "head" | "base" | "mergeable">> = {}) {
  const page = mountGitClientHarness(t, path => {
    if (path === "/git/state") return { workspace, view: { phase: "ready", counts: { conflicts: 0, staged: 0, changes: 0 } }, items: [], next_cursor: null, handed: [] };
    if (path === "/git/summary") return { workspace, summary: { head_commit: "a".repeat(40), revision: "v", branch: "topic", branches: ["main", "topic"], main_branch: "main",
      merging: false, staged: [], conflicted: [], upstream: "origin/topic", ahead: 0, behind: 0, remotes: [{ name: "origin" }] } };
    if (path === "/git/operations") return { workspace, items: [], next_cursor: null };
    if (path === "/git/pulls") return { state: "ready", repository: { owner: "corner", name: "shop" }, viewer: "linwan", open: [{ ...pull, ...source }], open_total: 1, merged: [], read_at: stamp };
    if (path === "/git/pulls/sends") return { sends: [], now: stamp };
    if (path === "/git/pulls/detail") return { ...detail, ...source };
    if (path === "/git/pulls/discussion") return talk;
    if (path === "/git/pulls/check") return { ...check, title: null, summary: null, text: null, url: null, failed_steps: ["Test opening hours"], places: [], places_total: 0 };
    if (path === "/git/pulls/file") return { ...file, patch: null, previous_path: null };
    if (path === "/git/pulls/fixes") return { fixes: [], notes: { on: false, since: null, taken: [] }, takers: [], local: { head: "topic", upstream: "origin/topic", behind: false, merging: false, remote: "origin" } };
    assert.fail(path);
  }, { locale });
  page.setVisible(true);
  await waitUntil(() => !page.q("[data-git-refresh]").disabled && page.count("GET /git/pulls") === 1, "repository ready");
  await setImmediate();
  assert.equal(page.q("[data-pull-do=open]").checkVisibility(), true);
  return page;
}

for (const part of ["sends", "detail", "discussion", "check", "file", "complete"]) {
  test("Return to a pull request after hiding the page at " + part, async t => {
    const page = await frame(t), path = "GET /git/pulls/" + part;
    const section = page.q("[data-git-pulls]");
    if (part !== "complete") page.blocked.add(path);
    page.q("[data-pull-do=open]").click();
    await setImmediate();
    const files = part === "file" || part === "complete";
    const openChecks = () => page.q("[data-pull-do=item][data-value=checks]").click();
    if (part === "check" || files) {
      openChecks();
      if (files) page.q("[data-pull-do=changes]").click();
      await setImmediate();
    }
    if (part !== "complete") assert.ok(page.pending.has(path));
    page.setVisible(false);
    if (part !== "file") await setImmediate();
    page.blocked.delete(path);
    page.setVisible(true);
    await waitUntil(() => !page.q("[data-git-refresh]").disabled && page.count("GET /git/summary") === 2, "returned to repository");
    await setImmediate();
    if (part !== "complete") {
      assert.ok(page.aborted.includes(path));
      assert.equal(page.count(path), 2);
    } else {
      for (const one of ["sends", "detail", "discussion", "check", "file"]) assert.equal(page.count("GET /git/pulls/" + one), 1, one);
    }
    assert.equal(section.checkVisibility(), true);
    if (files) {
      assert.ok(section.textContent.includes(pageText("zh", "git")("git.pulls.no-patch")));
      page.q("[data-pull-do=overview]").click();
    } else if (part !== "check") {
      openChecks();
      await setImmediate();
    }
    assert.ok(section.textContent.includes("Test opening hours"), section.textContent);
    page.q("[data-pull-do=activity]").click();
    assert.ok(section.textContent.includes("Closed by then."), section.textContent);
    assert.ok(page.requests.every(key => key.startsWith("GET ")), page.requests.join(", "));
  });
}

for (const locale of ["zh", "en", "ja"] as const) {
  for (const source of ["local", "fork", "unknown"] as const) test(`conflict instructions for a different PR branch (${locale}, ${source})`, async t => {
    const fork = source !== "local", base = "main", head = fork ? base : "feature/初回注文&delivery";
    const page = await frame(t, locale, { head, base, from_fork: fork, head_repository: source === "unknown" ? null : fork ? "lin/shop" : "corner/shop", mergeable: "conflicting" });
    page.q("[data-pull-do=open]").click();
    await setImmediate();
    const words = pageText(locale, "git");
    const row = page.q("[data-git-pulls]").querySelectorAll(".pr-line").find(line => line.querySelector("strong")?.textContent === words("git.pulls.state.conflict", { base }));
    assert.ok(row);
    assert.ok(row.checkVisibility());
    const help = row.querySelector("small")!.textContent;
    if (source === "unknown") {
      assert.equal(help, words("git.pulls.conflict-source-unknown"));
    } else {
      const target = fork ? "corner/shop:main" : base, branch = fork ? "lin/shop:main" : head;
      assert.ok(help.includes(target) && help.includes(branch), help);
      assert.equal(help, words("git.pulls.conflict-help", { base: target, head: branch }));
    }
    assert.equal(page.q("[data-git-branch]").textContent, "topic");
    assert.ok(page.requests.every(key => key.startsWith("GET ")), page.requests.join(", "));
  });
}
