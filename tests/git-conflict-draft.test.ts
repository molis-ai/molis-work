import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mountGitClientHarness, waitUntil } from "./fixtures/git-client.js";
import { pageText } from "./fixtures/page-text.js";

const block = (a: string, b: string) => ["<<<<<<< HEAD", a, "=======", b, ">>>>>>> topic"].join("\n");
const original = [block("A", "B"), "middle", block("X", "Y"), ""].join("\n");
const post = "POST /git/operations";
async function open(t: TestContext, locale: "zh" | "ja" | "en" = "zh") {
  const workspace = { workspace_id: "repo" }, path = "a.txt";
  let text = original;
  const page = mountGitClientHarness(t, route => {
    if (route === "/git/state") return { workspace, handed: [], next_cursor: null, view: { phase: "ready", counts: { conflicts: 1, staged: 0, changes: 0 } },
      items: [{ path: [path], label: path, kind: "conflicts", code: "UU" }] };
    if (route === "/git/summary") return { workspace, summary: { head_commit: "a".repeat(40), revision: "v", branch: "main", branches: ["main"],
      merging: true, staged: [], conflicted: [path], upstream: null, remotes: [] } };
    if (route === "/git/pulls") return { state: "not-connected" };
    if (route === "/git/operations") return { workspace, items: [], next_cursor: null };
    if (route === "/git/conflict") return { outcome: "conflict-file", path, text, ours: "main", theirs: "topic", revision: "v", conflicts: 2 };
    assert.fail(route);
  }, { locale });
  const { q, root } = page;
  const raw = Object.assign(q("[data-git-conflict-text]"), { setSelectionRange() {} });
  const resolve = q("[data-git-conflict-resolve]");
  const file = async () => {
    await waitUntil(() => root.querySelector("[data-git-path]")?.checkVisibility() === true, "list visible");
    q("[data-git-path]").click();
    await waitUntil(() => root.querySelector("[data-git-place]")?.checkVisibility() === true, "conflict ready");
  };
  const reopen = async (disk = text) => { text = disk; q("[data-git-close]").click(); await file(); };
  const part = (at: number, name: string) => q(`[data-git-place="${at}"] [data-git-${name}]`);
  const type = (field: typeof resolve, value: string) => { field.value = value; field.dispatchEvent({ type: "input" }); };
  const write = (at: number, words: string) => { part(at, "write").click(); type(part(at, "own"), words); };
  const toggle = () => q("[data-git-conflict-raw]").click();
  const submit = async (content: string) => {
    assert.equal(page.count(post), 0);
    assert.equal(resolve.disabled, false);
    resolve.click();
    await waitUntil(() => page.pending.has(post), "resolution requested");
    assert.equal(page.count(post), 1);
    assert.deepEqual(page.bodies.get(post)![0]!.operation, { action: "resolve", path, content });
  };
  page.blocked.add(post);
  page.setVisible(true);
  await file();
  const revisit = async () => {
    const reads = page.count("GET /git/summary");
    page.setVisible(false); page.setVisible(true);
    await waitUntil(() => page.count("GET /git/summary") > reads && !q("[data-git-refresh]").disabled, "revisited");
  };
  return { q, raw, resolve, part, write, toggle, reopen, submit, type, revisit };
}

const mine = "My draft\n<draft> 🟢";
test("settling the other conflict and revisiting the file preserve an unaccepted manual edit", async t => {
  const { raw, resolve, part, write, toggle, reopen, submit, revisit } = await open(t);
  write(0, mine);
  part(1, "take=ours").click();
  assert.equal(part(0, "own").value, mine);
  assert.equal(resolve.disabled, true);
  toggle();
  assert.equal(raw.value, block("A", "B") + "\nmiddle\nX\n");
  toggle();
  await revisit();
  assert.equal(part(0, "own").value, mine);
  await reopen();
  assert.equal(part(0, "own").value, mine);
  part(0, "own-use").click();
  await submit(mine + "\nmiddle\nX\n");
});

test("each manual edit can be cancelled independently, including an intentionally empty one", async t => {
  const { write, part, submit, reopen } = await open(t);
  write(0, ""); write(1, mine);
  await reopen();
  assert.equal(part(0, "own").value, "");
  part(0, "own-cancel").click();
  assert.equal(part(1, "own").value, mine);
  part(1, "own-use").click();
  part(0, "take=theirs").click();
  await submit("B\nmiddle\n" + mine + "\n");
});

for (const locale of ["zh", "en", "ja"] as const) test(`replacing the full file leaves the earlier draft available only to copy (${locale})`, async t => {
  const { write, toggle, raw, q, part, type, submit, reopen } = await open(t, locale);
  write(0, mine);
  toggle();
  type(raw, "Changed\n" + block("A", "B") + "\n");
  toggle();
  await reopen();
  const previous = q("[data-git-conflict-earlier]");
  assert.ok(previous.checkVisibility());
  assert.ok(previous.textContent.includes(pageText(locale, "git")("git.conflict.earlier", { place: 1 })));
  assert.ok(q("[data-git-conflict-earlier] textarea").hasAttribute("readonly"));
  assert.equal(q("[data-git-conflict-earlier] textarea").value, mine);
  part(0, "take=theirs").click();
  await submit("Changed\nB\n");
});

test("a new conflict inside an accepted manual edit cannot take the next draft", async t => {
  const { write, q, part, resolve, submit } = await open(t);
  write(1, mine); write(0, block("left", "right"));
  part(0, "own-use").click();
  assert.equal(resolve.disabled, true);
  assert.equal(q("[data-git-conflict-earlier] textarea").value, mine);
  part(0, "take=ours").click();
  part(1, "take=theirs").click();
  await submit("left\nmiddle\nY\n");
});

test("new disk contents wait for a choice and loading them clears the old local draft", async t => {
  const { write, q, part, raw, resolve, reopen } = await open(t);
  write(0, mine);
  await reopen(original + "new line\n");
  assert.equal(part(0, "own").value, mine);
  assert.ok(q("[data-git-conflict-changed]").checkVisibility());
  assert.equal(resolve.disabled, true);
  q("[data-git-conflict-use-disk]").click();
  assert.ok(part(0, "write").checkVisibility());
  assert.equal(raw.value, original + "new line\n");
  assert.ok(q("[data-git-conflict-earlier]").hidden);
});

test("choosing to reload a changed file discards the earlier reference along with its draft", async t => {
  const { q, write, raw, toggle, type, reopen } = await open(t);
  write(1, mine); toggle(); type(raw, "whole file\n" + block("one", "two"));
  await reopen(original + "new line\n");
  const earlier = q("[data-git-conflict-earlier]");
  assert.equal(q("[data-git-conflict-earlier] textarea").value, mine);
  q("[data-git-conflict-use-disk]").click();
  assert.ok(earlier.hidden);
  assert.equal(earlier.querySelectorAll("textarea").length, 0);
  await reopen();
  assert.ok(earlier.hidden);
  assert.equal(raw.value, original + "new line\n");
});
