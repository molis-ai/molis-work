import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";
import { codingModule } from "./coding-piece.js";
import { pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

class Node extends EventTarget {
  constructor(readonly tag: string) { super(); }
  open = false; value = ""; checked = false; disabled = false; readOnly = false; textContent = ""; dataset = {};
  children: Node[] = [];
  parent?: Node;
  append(...nodes: Node[]) { this.children.push(...nodes); for (const node of nodes) node.parent = this; }
  replaceChildren(...nodes: Node[]) { this.children = []; this.append(...nodes); }
  querySelectorAll(tag: string): Node[] { return this.children.flatMap(node => [...(node.tag === tag ? [node] : []), ...node.querySelectorAll(tag)]); }
  querySelector(tag: string) { return this.querySelectorAll(tag)[0]; }
  setAttribute() {}
  focus() {}
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this); }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event("close")); }
  click() { if (!this.disabled) this.dispatchEvent(new Event("click")); }
  typeIn(text: string) { assert.equal(this.readOnly, false); this.value = text; this.dispatchEvent(new Event("input")); }
  choose(checked: boolean) { assert.equal(this.disabled, false); this.checked = checked; this.dispatchEvent(new Event("change")); }
}

const code = codingModule("worktrees");

function page(locale = "zh") {
  const slots = new Map<string, Node>(), store = new Map<string, string>();
  const q = (selector: string) => {
    if (!slots.has(selector)) slots.set(selector, new Node(selector));
    return slots.get(selector)!;
  };
  const sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) };
  const document = { documentElement: {}, createElement: (tag: string) => new Node(tag) };
  const ctx = createContext({ document, window: { sessionStorage }, sessionStorage, crypto, location: { pathname: "/coding" },
    molisWorkRequest: { show: (node: Node, error: Error) => { node.textContent = error.message; } } });
  const packs = ["workbench", "coding"].map(owner => shippedPagePack(owner, locale));
  runInContext(pageTextScriptForPacks(locale, packs), ctx);
  const cleanup: Array<() => void> = [];
  const lifetime = { alive: true, listen: (node: Node, name: string, fn: EventListener) => node.addEventListener(name, fn),
    own: (fn: () => void) => cleanup.push(fn) };
  const dispose = () => { lifetime.alive = false; for (const fn of cleanup) fn(); };
  return { q, lifetime, dispose, store, words: pageTextForPacks(locale, packs), client: runInContext(code, ctx) };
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
  editor().typeIn(text);
  await refresh(Promise.resolve(view("first")));
  assert.equal(editor().value, text);
  assert.ok(use().disabled && prepare.disabled);
  editor().typeIn("My change");
  use().choose(true);
  const request = Promise.withResolvers<ReturnType<typeof view>>();
  await refresh(request.promise);
  editor().typeIn("My change\nplus this line\n");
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
  editor().typeIn("Chosen on first");
  use().choose(true);
  await refresh(Promise.resolve(view("second")));
  assert.equal(editor().value, conflict("second"));
  assert.ok(!use().checked && use().disabled && prepare.disabled);
  assert.equal(list.querySelectorAll("textarea").find(node => node.readOnly)?.value, "Chosen on first");
  assert.ok(list.querySelectorAll("summary").some(node => node.textContent === words("coding.integration.previous-draft", { path: "story.txt" })));
  editor().typeIn("Unselected on second");
  await refresh(Promise.resolve(view("third", true)));
  assert.deepEqual(list.querySelectorAll("textarea").map(node => node.readOnly && node.value), ["Chosen on first", "Unselected on second"]);
  assert.ok(!use().checked && prepare.disabled);
  use().choose(true);
  prepare.click();
  await setImmediate();
  assert.deepEqual(posts.map(request => request.files), [[{ path: ["story.txt"], revision: "third" }]]);
});

test("Coding C5: a failed refresh cannot prepare old files, and retrying the read keeps the choice", async () => {
  const { editor, use, prepare, posts, refresh } = await integrate();
  editor().typeIn("I meant this");
  use().choose(true);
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
  editor().typeIn("Not for any other file");
  use().choose(true);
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
  checks[1]!.choose(true);
  checks[2]!.choose(true);
  checks[1]!.choose(false);
  assert.ok(!prepare.disabled);
  prepare.click();
  await setImmediate();
  assert.deepEqual(posts.map(post => post.files), [[{ path: ["story.txt"], revision: "chosen" }]]);
});

test("Coding C6: no file with a reviewable version leaves preparation unavailable", async () => {
  const { list, prepare, posts, refresh, use } = await integrate();
  await refresh(Promise.resolve(view("chosen", true)));
  use().choose(true);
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
