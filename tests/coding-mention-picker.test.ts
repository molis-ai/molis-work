import assert from "node:assert/strict";
import test from "node:test";
import type { WorkspaceSymbols } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { ComposerOptions } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { codeLanguage, codeTokens, diffRowTokens } from "@molis-ai/molis-work-plugin-sdk/highlight";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codingMentions, type WorkspaceEntry } from "../plugins/native/coding/src/browser/mentions.js";
import { mountCodingComposer } from "../plugins/native/coding/src/browser/main/composer-mount.js";
import { materialSelection, workspaceFileIndex } from "../plugins/native/coding/src/materials.js";
import { chinesePagePacks, pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

test("ja in Los Angeles: explain a missing service, then offer all the definitions it supplies, each taken as its exact reference", async t => {
  const previous = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
  const ja = pageTextForPacks("ja", [shippedPagePack("coding", "ja")]);
  const file = "src/項目.custom", signal = new AbortController().signal;
  let result: WorkspaceSymbols = { outcome: "no-service" };
  const picker = codingMentions({ translate: ja, workspace: () => "project", files: async () => ({ entries: [{ path: file, kind: "file" }] }), symbols: async () => result,
    pick: async () => { throw new Error("a definition is taken from the definitions already read"); } });
  await assert.rejects(picker(file + "#", signal), { message: ja("coding.palette.no-service") });

  const names = [...Array.from({ length: 350 }, (_, index) => "項目" + index), "最後の定義"];
  result = { outcome: "symbols", fingerprint: "a".repeat(64), symbols: names.map((name, line) => ({
    name, range: { start: { line: line * 3, character: 2 }, end: { line: line * 3 + 2, character: 1 } },
  })) };
  assert.deepEqual((await picker(file + "#", signal)).map(row => row.title), names);
  const [last, ...others] = await picker(file + "#最後", signal);
  assert.equal(others.length, 0);
  assert.deepEqual([last!.title, last!.hint], ["最後の定義", ja("coding.palette.symbol-line", { line: 350 * 3 + 1 })]);
  // The definition in the revision its file's definitions were read at, as the whole lines it spans: the round finds it by its name.
  assert.deepEqual(await last!.take(signal), {
    ref: { subject: { kind: "workspace_file", id: "project:src/項目.custom" }, pin: { mode: "current", read_revision: "a".repeat(64) }, range: { anchor: "最後の定義", line: 1051, length: 3 } },
    title: "最後の定義", label: "最後の定義", hint: "src/項目.custom:1051" }, "the words that go in the text are its name, never `@path#name`");
});

test("62-4B-1a a file or folder chosen with @ is taken through the session as it is now, its label the plain path; a refusal is said in the page's words", async () => {
  const signal = new AbortController().signal, asked: Array<[string, WorkspaceEntry]> = [];
  const entries: WorkspaceEntry[] = [{ path: "README.md", kind: "file" }, { path: "src", kind: "folder" }, { path: "src/streaks.ts", kind: "file" }, { path: "src/gone.ts", kind: "file" }];
  const refOf = (entry: WorkspaceEntry): MaterialRef => ({ subject: { kind: entry.kind === "folder" ? "workspace_folder" : "workspace_file", id: `w:${entry.path}` }, pin: { mode: "current", read_revision: "b".repeat(64) } });
  const picker = codingMentions({ translate: key => key, workspace: () => "w", files: async () => ({ entries }), symbols: async () => ({ outcome: "no-service" }),
    pick: async (workspace, entry) => {
      asked.push([workspace, entry]);
      if (entry.path === "src/gone.ts") throw new Error("coding.palette.unreadable");
      return { ref: refOf(entry) };
    } });
  const rows = await picker("s", signal);
  assert.deepEqual(rows.map(row => [row.title, row.hint]), [["src/", undefined], ["streaks.ts", "src"], ["gone.ts", "src"]], "a name that starts with the words first, then the shorter path");
  assert.deepEqual(asked, [], "listing takes nothing");
  assert.deepEqual(await rows[0]!.take(signal), { ref: refOf(entries[1]!), title: "src/", label: "src/" });
  assert.deepEqual(await rows[1]!.take(signal), { ref: refOf(entries[2]!), title: "src/streaks.ts", label: "src/streaks.ts" });
  assert.deepEqual(asked, [["w", entries[1]], ["w", entries[2]]]);
  await assert.rejects(rows[2]!.take(signal), { message: "coding.palette.unreadable" });
  // With no folder chosen there is nothing to look in.
  const nowhere = codingMentions({ translate: key => key, workspace: () => "", files: async () => ({ entries }), symbols: async () => ({ outcome: "no-service" }), pick: async () => ({ ref: refOf(entries[0]!) }) });
  await assert.rejects(nowhere("s", signal), { message: "coding.palette.choose-workspace" });
});

test("a file made since the list was read is found with @ once a round has ended", async () => {
  const signal = new AbortController().signal, entries: WorkspaceEntry[] = [{ path: "src/a.ts", kind: "file" }];
  let reads = 0;
  const picker = codingMentions({ translate: key => key, workspace: () => "w", files: async () => { reads += 1; return { entries: [...entries] }; }, symbols: async () => ({ outcome: "no-service" }),
    pick: async () => ({ ref: { subject: { kind: "workspace_file", id: "w:src/a.ts" }, pin: { mode: "current", read_revision: "b".repeat(64) } } }) });
  assert.deepEqual((await picker("new", signal)).map(row => row.title), []);
  entries.push({ path: "src/new.ts", kind: "file" });
  assert.deepEqual((await picker("new", signal)).map(row => row.title), []);
  assert.equal(reads, 1, "typing on reads nothing again");
  picker.forget();
  assert.deepEqual((await picker("new", signal)).map(row => row.title), ["new.ts"]);
});

test("P2-9: active-round supplement deduplicates repeated @file and +file picks before steer", async t => {
  t.after(installTextForTest({ locale: "zh", packs: chinesePagePacks("coding") }));
  const zh = pageTextForPacks("zh", chinesePagePacks("coding"));
  const fileRef: MaterialRef = {
    subject: { kind: "workspace_file", id: "ws-1:src/a.ts" },
    pin: { mode: "current", read_revision: "a".repeat(64) },
  };
  const otherRef: MaterialRef = {
    subject: { kind: "workspace_file", id: "ws-1:src/b.ts" },
    pin: { mode: "current", read_revision: "b".repeat(64) },
  };

  const mounted: ComposerOptions[] = [];
  const steered: unknown[][] = [];
  const previousWindow = (globalThis as { window?: unknown }).window;
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const previousRequest = (globalThis as { molisWorkRequest?: unknown }).molisWorkRequest;
  Object.defineProperty(globalThis, "navigator", { value: { platform: "MacIntel" }, configurable: true });
  Object.assign(globalThis, {
    document: { documentElement: { hasAttribute: () => false } },
    window: {
      molisComposer: (_el: unknown, opts: ComposerOptions) => {
        mounted.push(opts);
        return { hold() {}, setRunning() {}, refresh() {}, destroy() {} };
      },
    },
    molisWorkRequest: async () => ({ sessions: [], models: [], workspaces: [], runtime: {} }),
  });
  try {
    const fakeEl = () => ({ hidden: false, disabled: false, href: "", textContent: "", title: "", dataset: { memoryBase: "/m" }, removeAttribute() {}, querySelectorAll: () => [] });
    const page = {
      readText: zh,
      host: { pluginRoute: (p: string) => p, invalidate() {}, openItem() {} },
      lifetime: { alive: false, visible: false, signal: new AbortController().signal },
      root: { dataset: {} },
      input: { placeholder: "" },
      q: () => fakeEl(),
      refs: {
        composerModels: { current: () => "", sighted: () => "", summary: () => "", controls() {}, choose() {} },
        draft: { adapter: () => ({ read: async () => "", write: async () => {} }), flush: async () => {}, took: async () => {}, sending() {} },
        mentions: async () => [],
        inputReceipts: {
          steer: async (_id: string, _runId: string, _task: string, _delivery: string, materials: unknown[], arrived: () => void) => {
            steered.push(materials);
            arrived();
            return "ok";
          },
          inDoubt: () => false,
        },
      },
      s: {
        current: "s1",
        sessionOnShow: true,
        lastRun: { phase: "running", ref: { session_id: "rs1", run_id: "run-1" }, frozen: {} },
        materialSelections: new Map(), brought: new Map(),
        state: { models: [], sessions: [], workspaces: [] },
        follow: { resume() {} },
        freshSentText: new Set<string>(),
      },
    };
    mountCodingComposer(page as never, "s1");
    assert.equal(mounted.length, 1);
    const mountedOptions = mounted[0]!;
    const duplicateInput = [
      { kind: "mention" as const, ref: fileRef, title: "src/a.ts" },
      { kind: "mention" as const, ref: fileRef, title: "src/a.ts" },
      { kind: "material" as const, ref: fileRef, title: "src/a.ts", source: { capability_id: "materials.pick", provider_id: "p" } },
      { kind: "mention" as const, ref: otherRef, title: "src/b.ts" },
    ];
    // Confirm the server rejects the un-deduped list before our client fix.
    assert.throws(() => materialSelection(duplicateInput.map(m => ({ ref: m.ref, title: m.title }))), { text_key: "coding.error.material-duplicate" });

    let acknowledged = false;
    const outcome = await mountedOptions.submit(
      { text: "看 src/a.ts 和 src/a.ts 与 src/b.ts", materials: duplicateInput, delivery: "next-boundary", controls: {}, request_id: "req-1" },
      new AbortController().signal,
      () => { acknowledged = true; },
    );
    assert.equal(outcome.state, "sent");
    assert.equal(acknowledged, true);
    assert.equal(steered.length, 1);
    assert.deepEqual(steered[0], [
      { ref: fileRef, title: "src/a.ts", changed: "read-latest" },
      { ref: otherRef, title: "src/b.ts", changed: "read-latest" },
    ]);
    assert.equal(materialSelection(steered[0]).length, 2, "deduplicated steer picks pass server materialSelection");
  } finally {
    if (previousDocument) Object.defineProperty(globalThis, "document", previousDocument);
    else Reflect.deleteProperty(globalThis, "document");
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    Object.assign(globalThis, { window: previousWindow, molisWorkRequest: previousRequest });
  }
});

test("the @ index lists the workspace's files and folders, each as its own kind, shallow paths first", async () => {
  const read = async (query: { path: readonly string[]; kind: string }) => {
    const path = query.path.join("/");
    if (query.kind === "directory" && path === "src") return { outcome: "directory" as const, truncated: false, entries: [
      { name: "streaks.ts", kind: "file", path: ["src", "streaks.ts"] }, { name: "lib", kind: "directory", path: ["src", "lib"] }, { name: "habits.ts", kind: "file", path: ["src", "habits.ts"] }] };
    if (query.kind === "directory" && path === "") return { outcome: "directory" as const, truncated: false, entries: [{ name: "src", kind: "directory", path: ["src"] },
      { name: "node_modules", kind: "directory", path: ["node_modules"] }, { name: "README.md", kind: "file", path: ["README.md"] }] };
    if (query.kind === "directory" && path === "src/lib") return { outcome: "directory" as const, truncated: false, entries: [] };
    return { outcome: "unsupported" as const };
  };
  const index = await workspaceFileIndex(read as never, "w");
  assert.deepEqual(index, { truncated: false, entries: [{ path: "README.md", kind: "file" }, { path: "src", kind: "folder" },
    { path: "src/habits.ts", kind: "file" }, { path: "src/lib", kind: "folder" }, { path: "src/streaks.ts", kind: "file" }] }, "dependency folders are not offered");
});

const highlightKinds = (text: string, language: string) => codeTokens(text, language).filter(([kind]) => kind).map(([kind, value]) => `${kind}:${value}`);

test("语法高亮只切分文本并标注种类，不产出任何标记；常见语言各得其所", () => {
  assert.deepEqual(highlightKinds('export function f(a: string) { return "x" + 1; } // done', "ts"),
    ["keyword:export", "keyword:function", "function:f", "operator::", "keyword:string", "keyword:return", 'string:"x"', "operator:+", "number:1", "comment:// done"]);
  assert.deepEqual(highlightKinds('{"name": "a", "n": 2, "ok": true}', "json"), ['property:"name"', "operator::", 'string:"a"', 'property:"n"', "operator::", "number:2", 'property:"ok"', "operator::", "keyword:true"]);
  assert.deepEqual(highlightKinds("def run(x):\n    # note\n    return None", "python"), ["keyword:def", "function:run", "operator::", "comment:# note", "keyword:return", "keyword:None"]);
  assert.deepEqual(highlightKinds("+ added\n- removed\n@@ -1 +1 @@\n", "diff"), ["inserted:+ added\n", "deleted:- removed\n", "meta:@@ -1 +1 @@\n"]);
  assert.deepEqual(highlightKinds('<a href="x">hi</a>', "html"), ["tag:<a", "attribute: href", 'string:"x"', "tag:>", "tag:</a>"]);
  const hostile = '"<img src=x onerror=alert(1)>"';
  assert.equal(codeTokens(hostile, "js").map(([, value]) => value).join(""), hostile, "the pieces are the text itself, to be placed as text nodes");
  assert.equal(codeLanguage("language-typescript"), "ts"); assert.equal(codeLanguage("src/a/b.test.mts"), "ts"); assert.equal(codeLanguage("README"), "");
});

test("差异按行着色时，跨行的块注释在同一侧连续，注释结束后的代码照常着色", () => {
  const rows = [
    { kind: "insert", text: "/**" }, { kind: "insert", text: " * Build a summary; `limit` is optional." }, { kind: "delete", text: "const old = 1;" },
    { kind: "insert", text: " */" }, { kind: "insert", text: "export function habitSummary() {" }, { kind: "context", text: "}" },
  ];
  const painted = diffRowTokens(rows, "ts", codeTokens);
  assert.deepEqual(painted.map(row => row.map(([, value]) => value).join("")), rows.map(row => row.text), "each row keeps exactly its own text");
  assert.deepEqual(painted[1].map(([kind]) => kind), ["comment"], "a line inside the comment is all comment, backticks included");
  assert.ok(painted[2].some(([kind, value]) => kind === "keyword" && value === "const"), "the old side was never inside the comment");
  assert.deepEqual(painted[3].map(([kind]) => kind), ["comment"]);
  assert.ok(painted[4].some(([kind, value]) => kind === "keyword" && value === "export"), "code after the closing line is code again");
  assert.deepEqual(diffRowTokens([{ kind: "insert", text: "# not a comment opener /*" }, { kind: "insert", text: "x = 1" }], "py", codeTokens)[1].some(([kind]) => kind === "comment"), false, "languages without block comments carry nothing");
});
