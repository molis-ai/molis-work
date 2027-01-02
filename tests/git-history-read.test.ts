import assert from "node:assert/strict";
import test from "node:test";
import { mountGitClientHarness, waitUntil } from "./fixtures/git-client.js";
import { pageText } from "./fixtures/page-text.js";

for (const locale of ["zh", "en", "ja"] as const) test(`Git history distinguishes a failed read, no operations and a recovered receipt (${locale})`, async t => {
  const workspace = { workspace_id: "repo" }, words = pageText(locale, "git");
  let failing = true;
  const items: unknown[] = [];
  const page = mountGitClientHarness(t, (path, method) => {
    assert.equal(method, "GET");
    if (path === "/git/state") return { workspace, view: { phase: "ready", counts: { conflicts: 0, staged: 0, changes: 0 } }, items: [], next_cursor: null, handed: [] };
    if (path === "/git/summary") return { workspace, summary: { head_commit: "a".repeat(40), revision: "v", branch: "main", branches: ["main"],
      merging: false, staged: [], conflicted: [], upstream: null, remotes: [] } };
    if (path === "/git/pulls") return { state: "not-connected" };
    if (path === "/git/operations") {
      if (failing) throw new Error("offline");
      return { workspace, items, next_cursor: null };
    }
    assert.fail(path);
  }, { locale });
  const history = page.q("[data-git-operations]"), recent = page.q("[data-git-recent]"), get = "GET /git/operations";
  const idle = () => !page.q("[data-git-refresh]").disabled;
  page.setVisible(true);
  await waitUntil(() => page.count(get) === 1 && idle(), "read failed");
  assert.ok(recent.checkVisibility());
  assert.ok(recent.textContent.includes(words("git.history.failed")));
  page.q("[data-git-history]").click();
  assert.ok(history.checkVisibility());
  assert.ok(history.textContent.includes(words("git.history.failed")));
  failing = false;
  const retry = history.querySelector("button")!;
  retry.click(); retry.click();
  await waitUntil(() => page.count(get) === 2 && history.textContent.includes(words("git.history.empty")), "successfully read empty history");
  assert.equal(history.querySelector("button"), null);
  assert.equal(recent.textContent, "");
  failing = true;
  await page.fireRefresh();
  await waitUntil(() => page.count(get) === 3 && idle(), "another failed read");
  assert.ok(history.textContent.includes(words("git.history.failed")));
  page.q("[data-git-close]").click();
  items.push({ operation_id: "one", review_id: "r", outcome: "succeeded", tool: "git-commit", requested_at: new Date().toISOString() });
  failing = false;
  recent.querySelector("button")!.click();
  await waitUntil(() => page.count(get) === 4 && recent.querySelector("[data-outcome=succeeded]") !== null, "recent operation recovered");
  page.q("[data-git-history]").click();
  assert.equal(history.querySelectorAll("[data-outcome=succeeded]").length, 1);
  assert.ok(!history.textContent.includes(words("git.history.failed")));
  assert.equal(page.count("GET /git/state"), 2);
  assert.equal(page.count("GET /git/summary"), 2);
  assert.ok(page.requests.every(request => request.startsWith("GET ")));
});
