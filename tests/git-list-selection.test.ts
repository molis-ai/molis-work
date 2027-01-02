import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { branchId, handoverId } from "../plugins/native/git/dist/changes.js";
import { pageText } from "./fixtures/page-text.js";
import { mountGitClientHarness, waitUntil } from "./fixtures/git-client.js";

async function list(t: TestContext, action: "stage" | "unstage", locale: "zh" | "ja" | "en" = "zh") {
  const kind = action === "stage" ? "changes" : "staged";
  let next: string | null = null, waiting = false;
  const page = mountGitClientHarness(t, (path, _method, _body, query) => {
    const workspace_id = query.get("workspace_id") ?? "first", workspace = { workspace_id, name: workspace_id };
    if (path === "/git/state") return {
      workspace, elsewhere: workspace_id === "second", view: { phase: "ready", counts: { conflicts: 0, changes: 0, staged: 0, [kind]: 2 } },
      items: ["same", workspace_id].map(label => ({ path: [label], label, kind, code: kind === "staged" ? "M " : " M" })), next_cursor: next, handed: waiting ? ["first"] : [],
    };
    if (path === "/git/summary") return { workspace, summary: { head_commit: "c".repeat(40), revision: workspace_id, branch: "main", branches: ["main"], merging: false, staged: [], conflicted: [], upstream: null, remotes: [] } };
    if (path === "/git/operations") return { workspace, items: [], next_cursor: null };
    if (path === "/git/pulls") return { state: "not-connected" };
    assert.fail(path);
  }, { locale });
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
  const take = "POST /git/commits/taken";
  const receive = (more = false) => {
    if (more) next = "page2";
    page.blocked.add(take);
    page.root.dispatchEvent({ type: "molis-work:select-item", detail: { itemId: handoverId("first"), intent: "open" } });
    return waitUntil(() => page.pending.has(take), "files requested");
  };
  const answer = (name = "first") => page.pending.get(take)![0]!.resolve({ handed: { paths: [name], message: "Handed over" } });
  const status = () => page.q("[data-git-sc-status]").textContent;
  return { ...page, button, message, pick, picked, ready, open, post, receive, answer, status, stillWaiting: () => { waiting = true; } };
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

for (const locale of ["zh", "en", "ja"] as const) test(`new picks win over files that arrive later (${locale})`, async t => {
  const { receive, answer, pick, picked, status, message, count, button, bodies, post } = await list(t, "stage", locale);
  await receive();
  pick();
  message.value = "Mine\n🟢"; message.dispatchEvent({ type: "input" });
  answer();
  await waitUntil(() => status() !== "", "handover settled");
  assert.deepEqual(picked(), ["same"]);
  assert.equal(message.value, "Mine\n🟢");
  assert.ok(status().includes(pageText(locale, "git")("git.handed.selection-kept")));
  assert.equal(count(post), 0);
  button.click();
  assert.deepEqual(bodies.get(post)![0]!.files, [{ path: ["same"] }]);
});

test("clearing the last pick and the message during a handover leaves both empty", async t => {
  const { receive, answer, pick, picked, message, status, post, count } = await list(t, "stage");
  await receive();
  pick(); pick();
  for (const value of ["Mine", ""]) { message.value = value; message.dispatchEvent({ type: "input" }); }
  answer();
  await waitUntil(() => status() !== "", "handover settled");
  assert.deepEqual(picked(), []);
  assert.equal(message.value, "");
  assert.equal(count(post), 0);
});

test("a manually cleared message stays empty when untouched file picks arrive", async t => {
  const { receive, answer, picked, message, status } = await list(t, "stage");
  await receive();
  for (const value of ["Mine", ""]) { message.value = value; message.dispatchEvent({ type: "input" }); }
  answer();
  await waitUntil(() => status() !== "", "handover settled");
  assert.deepEqual(picked(), ["first"]);
  assert.equal(message.value, "");
});

test("a selection made while looking for a handed file on the next page survives", async t => {
  const { receive, answer, blocked, pending, pick, picked, message, status } = await list(t, "stage");
  await receive(true);
  const read = "GET /git/state";
  blocked.add(read);
  answer("late");
  await waitUntil(() => pending.has(read), "looking on the next page");
  pick();
  pending.get(read)![0]!.resolve({ workspace: { workspace_id: "first" }, items: [{ path: ["late"], label: "late", kind: "changes", code: " M" }], next_cursor: null });
  await waitUntil(() => status() !== "", "handover settled");
  assert.deepEqual(picked(), ["same"]);
  assert.equal(message.value, "");
});

test("returning to a folder cannot revive an earlier handover", async t => {
  const { receive, answer, pick, picked, open, ready, message, count, post } = await list(t, "stage");
  await receive();
  open("second"); await ready("second");
  open("first"); await ready("first");
  pick();
  answer();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(picked(), ["same"]);
  assert.equal(message.value, "");
  assert.equal(count(post), 0);
});

for (const change of ["pick", "unpick", "clear-text", "none", "moved", "gone"]) test("rechecking a failed handover after " + change, async t => {
  const page = await list(t, "stage"), take = "POST /git/commits/taken";
  await page.receive();
  page.pending.get(take)![0]!.reject(new Error("interrupted receipt"));
  await waitUntil(() => page.status() !== "", "asked to refresh");
  if (change !== "gone") page.stillWaiting();
  if (change === "pick" || change === "unpick") page.pick();
  if (change === "unpick") page.pick();
  if (change !== "none") for (const value of ["My words", ""]) {
    page.message.value = value;
    page.message.dispatchEvent({ type: "input" });
  }
  if (change === "moved") {
    page.root.dispatchEvent({ type: "molis-work:select-item", detail: { itemId: handoverId("first"), intent: "restore" } });
    page.open("second");
  } else page.q("[data-git-refresh]").click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.count(page.post), 0);
  if (change === "moved" || change === "gone") {
    assert.equal(page.count(take), 1);
    await page.ready(change === "moved" ? "second" : "first");
    assert.deepEqual(page.picked(), []);
    return;
  }
  assert.equal(page.count(take), 2);
  page.pending.get(take)![1]!.resolve({ handed: { paths: ["first"], message: "Handed over" } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(page.picked(), change === "pick" ? ["same"] : change === "unpick" ? [] : ["first"]);
  assert.equal(page.message.value, change === "none" ? "Handed over" : "");
  assert.equal(page.count(page.post), 0);
});

test("changing folders while the original handover is still offered does not pull the tab back", async t => {
  const page = await list(t, "stage");
  await page.receive();
  page.stillWaiting();
  page.open("second");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.count("POST /git/commits/taken"), 1);
  page.answer();
  await page.ready("second");
  assert.deepEqual(page.picked(), []);
  assert.equal(page.message.value, "");
  assert.equal(page.count(page.post), 0);
});
