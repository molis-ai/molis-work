import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInContext } from "node:vm";
import { codingModule } from "./coding-piece.js";
import { codingPageView, typeIn } from "./fixtures/coding-page-view.js";
import type { MiniElement } from "./fixtures/mini-element.js";

const code = codingModule("worktrees");

function page(locale = "zh") {
  const view = codingPageView(locale);
  view.ctx.molisWorkRequest = { show: (node: MiniElement, error: Error) => { node.textContent = error.message; } };
  return { ...view, client: runInContext(code, view.ctx) };
}

function choose(node: MiniElement, checked: boolean) {
  assert.equal(node.disabled, false);
  node.checked = checked;
  node.dispatchEvent({ type: "change" });
}

const conflict = (revision: string) => "<<<<<<< Main\nmain-" + revision + "\n=======\ncopy-" + revision + "\n>>>>>>> Copy\n";
const view = (revision: string | undefined, selectable = false, workspace_id = "main") => ({
  workspace_id, source_path: "Copy", target_path: "Main", branch: "feature",
  files: [{ path: ["story.txt"], ...(revision ? { revision } : {}), selectable, target: "modified", ...(!selectable && revision ? { conflict: { clean: false, merged_text: conflict(revision) } } : {}) }],
});

async function integrate(locale?: string) {
  const { q, lifetime, dispose, client, store, words } = page(locale);
  const slot = (name: string) => q("[data-coding-integration-" + name + "]");
  const list = slot("files"), prepare = slot("prepare");
  const posts: Array<{ files: { path: string[]; revision: string; resolution?: string }[] }> = [];
  let read = Promise.resolve(view("first"));
  const dialog = client.worktreeIntegration({ lifetime, q, reviews: async () => {}, api: async (path: string, method: string, body: typeof posts[number]) => {
    assert.equal(path, "/sessions/task/worktrees/copy/integration");
    if (method === "POST") { posts.push(structuredClone(body)); return {}; }
    return read;
  } });
  const open = () => dialog.open("task", "copy");
  const refresh = async (next: Promise<ReturnType<typeof view>>) => {
    read = next;
    slot("refresh").click();
    await setImmediate();
  };
  const editor = () => {
    const current = () => list.querySelectorAll("textarea").find(node => !node.readOnly);
    if (!current()) list.querySelector("button")!.click();
    return current()!;
  };
  const use = () => list.querySelectorAll("input").at(-1)!;
  await open();
  return { slot, list, prepare, editor, use, refresh, open, posts, dispose, store, words };
}

test("Coding C5: reading the same file keeps unselected and unfinished edits, including changes during the read", async () => {
  const { editor, refresh, use, prepare, posts, store } = await integrate();
  const text = "My new start\n" + conflict("first");
  typeIn(editor(), text);
  await refresh(Promise.resolve(view("first")));
  assert.equal(editor().value, text);
  assert.ok(use().disabled && prepare.disabled);
  typeIn(editor(), "My change");
  choose(use(), true);
  const request = Promise.withResolvers<ReturnType<typeof view>>();
  await refresh(request.promise);
  typeIn(editor(), "My change\nplus this line\n");
  assert.ok(prepare.disabled);
  request.resolve(view("first"));
  await setImmediate();
  assert.equal(editor().value, "My change\nplus this line\n");
  assert.ok(use().checked && !prepare.disabled);
  prepare.click();
  prepare.click();
  await setImmediate();
  assert.deepEqual(posts.map(request => request.files), [[{ path: ["story.txt"], revision: "first", resolution: "My change\nplus this line\n" }]]);
  assert.ok([...store.values()].some(item => item.includes("story.txt")));
  assert.ok(![...store.values()].some(item => item.includes("My change")));
});

for (const locale of ["zh", "en", "ja"]) test("Coding C5: the earlier draft is available only to copy after a change — " + locale, async () => {
  const { list, use, refresh, editor, prepare, posts, words } = await integrate(locale);
  typeIn(editor(), "Chosen on first");
  choose(use(), true);
  await refresh(Promise.resolve(view("second")));
  assert.equal(editor().value, conflict("second"));
  assert.ok(!use().checked && use().disabled && prepare.disabled);
  assert.equal(list.querySelectorAll("textarea").find(node => node.readOnly)?.value, "Chosen on first");
  assert.ok(list.querySelectorAll("summary").some(node => node.textContent === words("coding.integration.previous-draft", { path: "story.txt" })));
  typeIn(editor(), "Unselected on second");
  await refresh(Promise.resolve(view("third", true)));
  assert.deepEqual(list.querySelectorAll("textarea").map(node => node.readOnly && node.value), ["Chosen on first", "Unselected on second"]);
  assert.ok(!use().checked && prepare.disabled);
  choose(use(), true);
  prepare.click();
  await setImmediate();
  assert.deepEqual(posts.map(request => request.files), [[{ path: ["story.txt"], revision: "third" }]]);
});

test("Coding C5: a failed refresh cannot prepare old files, and retrying the read keeps the choice", async () => {
  const { editor, use, prepare, posts, refresh } = await integrate();
  typeIn(editor(), "I meant this");
  choose(use(), true);
  await refresh(Promise.reject(new Error("offline")));
  assert.ok(prepare.disabled);
  prepare.click();
  await refresh(Promise.resolve(view("first")));
  assert.equal(editor().value, "I meant this");
  assert.ok(use().checked && !prepare.disabled);
  assert.equal(posts.length, 0);
});

for (const reason of ["other workspace", "missing file", "close", "dispose"]) test("Coding C5: a handwritten merge stays only on its open file — " + reason, async () => {
  const { list, slot, editor, use, refresh, open, dispose, posts } = await integrate();
  typeIn(editor(), "Not for any other file");
  choose(use(), true);
  if (reason === "other workspace") await refresh(Promise.resolve(view("first", false, "other")));
  if (reason === "missing file") {
    await refresh(Promise.resolve({ ...view("first"), files: [] }));
    await refresh(Promise.resolve(view("first")));
  }
  if (reason === "close") { slot("close").click(); await open(); }
  if (reason === "dispose") {
    const pending = Promise.withResolvers<ReturnType<typeof view>>();
    await refresh(pending.promise);
    dispose();
    pending.resolve(view("first"));
    await setImmediate();
    assert.equal(list.children.length, 0);
  } else {
    assert.equal(editor().value, conflict("first"));
    assert.ok(!use().checked);
    assert.ok(!list.querySelectorAll("textarea").some(node => node.value.includes("Not for")));
  }
  assert.equal(posts.length, 0);
});

test("Coding C6: a skipped file without a revision cannot join the selected file or stop it going for review", async () => {
  const { list, prepare, posts, refresh } = await integrate();
  const preview = view("chosen", true);
  const skipped = { ...view(undefined).files[0]!, path: ["logo.png"], reason: "Binary file" };
  const omitted = { ...preview.files[0]!, path: ["not-now.txt"] };
  await refresh(Promise.resolve({ ...preview, files: [skipped, omitted, ...preview.files] }));
  const checks = list.querySelectorAll("input");
  assert.ok(checks[0]!.disabled && !checks[0]!.checked);
  assert.ok(list.querySelectorAll("p").some(node => node.textContent === skipped.reason));
  choose(checks[1]!, true);
  choose(checks[2]!, true);
  choose(checks[1]!, false);
  assert.ok(!prepare.disabled);
  prepare.click();
  await setImmediate();
  assert.deepEqual(posts.map(post => post.files), [[{ path: ["story.txt"], revision: "chosen" }]]);
});

test("Coding C6: no file with a reviewable version leaves preparation unavailable", async () => {
  const { list, prepare, posts, refresh, use } = await integrate();
  await refresh(Promise.resolve(view("chosen", true)));
  choose(use(), true);
  assert.ok(!prepare.disabled);
  const skipped = view(undefined);
  await refresh(Promise.resolve({ ...skipped, files: [...skipped.files, { ...view(undefined, true).files[0]!, path: ["other.txt"] }] }));
  assert.ok(list.querySelectorAll("input").every(node => node.disabled && !node.checked));
  assert.ok(prepare.disabled);
  prepare.click();
  await setImmediate();
  assert.deepEqual(posts, []);
});

const folders = (name?: string) => ({ removed: [] as string[], worktrees: name ? [
  { worktree_id: name, canonical_path: "work/" + name, branch: "feature", base_commit: "base" },
] : [] });

function picker(locale: string) {
  const { q, lifetime, client, words } = page(locale);
  const slot = (name: string) => q("[data-coding-worktrees-" + name + "]");
  let current = "original";
  const reads: Array<{ path: string; reply: ReturnType<typeof Promise.withResolvers<ReturnType<typeof folders>>> }> = [];
  const removal = Promise.withResolvers<void>();
  client.worktrees({ lifetime, q, current: () => current, workspace: () => current + "-folder", workspaceLabel: () => current,
    chosen: () => "removed-copy", removed: () => removal.promise, api: (path: string, method: string | undefined) => {
      assert.ok(!method || method === "GET");
      const reply = Promise.withResolvers<ReturnType<typeof folders>>();
      reads.push({ path, reply });
      return reply.promise;
    } });
  const reopen = (name: string) => { slot("close").click(); current = name; slot("open").click(); };
  slot("open").click();
  return { slot, reads, words, reopen, removal, list: slot("list"), message: slot("status") };
}

for (const [locale, next] of [["zh", "original"], ["en", "another"], ["ja", "original"]] as const) {
  test("Coding C7: reopening the worktree picker reads again and ignores the earlier list or failure — " + locale, async () => {
    const { reads, words, slot, list, message, reopen } = picker(locale);
    reopen(next);
    slot("refresh").click();
    assert.deepEqual(reads.map(read => read.path), ["/workspaces/original-folder/worktrees", "/workspaces/" + next + "-folder/worktrees"]);
    assert.equal(message.textContent, words("coding.worktrees.loading"));
    if (locale === "ja") reads[0]!.reply.reject(new Error("older failure"));
    else reads[0]!.reply.resolve(folders("older"));
    await setImmediate();
    slot("refresh").click();
    assert.equal(reads.length, 2);
    assert.equal(message.textContent, words("coding.worktrees.loading"));
    reads[1]!.reply.resolve(folders("newer"));
    await setImmediate();
    assert.equal(list.querySelector("p")?.textContent, "work/newer");
    assert.equal(message.textContent, "");
  });
}

test("Coding C7: an earlier removal still settling cannot replace a new empty list after a retry", async () => {
  const { reads, slot, removal, words, list, message, reopen } = picker("en");
  reads[0]!.reply.resolve({ ...folders("older"), removed: ["removed-copy"] });
  await setImmediate();
  reopen("another");
  assert.equal(reads.length, 2);
  reads[1]!.reply.reject(new Error("current failure"));
  await setImmediate();
  assert.equal(message.textContent, "current failure");
  slot("refresh").click();
  reads[2]!.reply.resolve(folders());
  await setImmediate();
  removal.resolve();
  await setImmediate();
  assert.equal(message.textContent, "");
  assert.equal(list.querySelector("p")?.textContent, words("coding.worktrees.none"));
});
