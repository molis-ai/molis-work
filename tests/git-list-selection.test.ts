import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { branchId } from "../plugins/native/git/src/changes.js";
import { mountGitClientHarness, waitUntil } from "./fixtures/git-client.js";

async function list(t: TestContext, action: "stage" | "unstage") {
  const kind = action === "stage" ? "changes" : "staged";
  const page = mountGitClientHarness(t, (path, _method, _body, query) => {
    const workspace_id = query.get("workspace_id") ?? "first", workspace = { workspace_id, name: workspace_id };
    if (path === "/git/state") return {
      workspace, elsewhere: workspace_id === "second", view: { phase: "ready", counts: { conflicts: 0, changes: 0, staged: 0, [kind]: 2 } },
      items: ["same", workspace_id].map(label => ({ path: [label], label, kind, code: kind === "staged" ? "M " : " M" })), next_cursor: null, handed: [],
    };
    if (path === "/git/summary") return { workspace, summary: { head_commit: "c".repeat(40), revision: workspace_id, branch: "main", branches: ["main"], merging: false, staged: [], conflicted: [], upstream: null, remotes: [] } };
    if (path === "/git/operations") return { workspace, items: [], next_cursor: null };
    if (path === "/git/pulls") return { state: "not-connected" };
    assert.fail(path);
  });
  const button = page.q(`[data-git-all="${action}"]`), message = page.q("[data-git-commit-message]");
  const rows = () => page.root.querySelectorAll("[data-git-path]");
  const pick = (index = 0) => rows()[index]!.querySelector(".mw-check")!.click();
  const picked = () => rows().filter(row => row.getAttribute("aria-selected") === "true").map(row => row.title);
  const ready = (folder: string) => waitUntil(() => !page.q("[data-git-refresh]").disabled && rows()[1]?.title === folder && button.checkVisibility(), "folder " + folder);
  const open = (folder: string) => page.root.dispatchEvent({ type: "molis-work:select-item", detail: { itemId: branchId(folder, "origin", "main"), intent: "open" } });
  const post = "POST /git/prepare-index";
  page.blocked.add(post);
  page.setVisible(true);
  await ready("first");
  return { ...page, button, message, pick, picked, ready, open, post };
}

for (const action of ["stage", "unstage"] as const) {
  test(`${action} cannot cross folders while the new folder is loading`, async t => {
    const { button, message, pick, picked, ready, open, post, blocked, pending, count, bodies } = await list(t, action);
    message.value = "My first folder"; message.dispatchEvent({ type: "input" });
    pick(); assert.deepEqual(picked(), ["same"]);
    const read = "GET /git/summary";
    blocked.add(read);
    button.dispatchEvent({ type: "pointerdown" });
    open("second");
    await waitUntil(() => pending.has(read), "next repository's state arrived before its summary");
    button.click();
    assert.equal(count(post), 0, "the first list must not act on the new repository");
    assert.equal(button.checkVisibility(), false);
    blocked.delete(read);
    pending.get(read)![0]!.resolve({ workspace: { workspace_id: "second" }, summary: null });
    await ready("second");
    assert.deepEqual(picked(), []);
    assert.equal(message.value, "");
    open("first");
    await ready("first");
    assert.equal(message.value, "My first folder");
    pick(1); button.click();
    await waitUntil(() => count(post) === 1, "explicit new selection");
    const request = bodies.get(post)![0]!;
    assert.equal(request.workspace_id, "first");
    assert.equal(request.action, action);
    assert.deepEqual(request.files, [{ path: ["first"] }]);
  });

  test(`${action} keeps its scope even when the last pick disappears before release`, async t => {
    const { button, pick, picked, post, bodies, count } = await list(t, action);
    pick();
    button.dispatchEvent({ type: "pointerdown" });
    pick();
    assert.deepEqual(picked(), []);
    button.click();
    assert.equal(count(post), 0);
    button.click();
    await waitUntil(() => count(post) === 1, "the explicit all button remains available");
    assert.equal(bodies.get(post)![0]!.files, undefined);
  });

  test(`the ${action} click cannot apply a different selection with the same number of files`, async t => {
    const { button, pick, picked, post, bodies, count } = await list(t, action);
    pick(); button.dispatchEvent({ type: "pointerdown" });
    pick(); pick(1); button.click();
    assert.equal(count(post), 0);
    assert.deepEqual(picked(), ["first"]);
    button.click();
    await waitUntil(() => count(post) === 1, "only the new press can send the new file");
    assert.deepEqual(bodies.get(post)![0]!.files, [{ path: ["first"] }]);
  });
}
