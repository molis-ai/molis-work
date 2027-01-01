import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTarget } from "@molis-ai/molis-work-contracts/platform/refresh";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import assert from "node:assert/strict";
import test from "node:test";
import { createContext, runInContext } from "node:vm";

import {
  createDiffPlugin,
  compareChangeSet,
  compareRunChangeSet,
  compareSnapshots,
  DIFF_LABELS,
  DIFF_PLUGIN_ID,
  diffManifest,
  emptyDiff,
  recoveryMessage,
  type DiffSource,
  type DiffView,
} from "@molis-ai/molis-work-plugin-diff";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { pageTextScript } from "./fixtures/page-text.js";
import { compareHunks, compareTexts, countChangedLines, hunkRows, parseUnifiedDiff, renderDiff } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import {
  DIFF_STEP_BUDGET,
  alignSplitRows,
  joinLines,
  splitLines,
  textDiffRow,
} from "@molis-ai/molis-work-plugin-sdk";
import { person } from "./fixtures/home-runtime.js";
import { diffPageText } from "./fixtures/diff-page-text.js";

/** Both sides rebuilt from the steps, so a round trip can be asserted. */
const reconstructSides = (ops: ReturnType<typeof compareTexts>["ops"]) => ({
  before: joinLines(ops.filter(op => op.kind !== "insert").map(op => op.line)), after: joinLines(ops.filter(op => op.kind !== "delete").map(op => op.line)),
});

const WS = { workspace_id: "ws-1", name: "项目" };

test("Diff refreshes its two comparison views when the bound input changes", async () => {
  const notices: (InvalidateTarget | undefined)[] = [];
  const context: PluginStartContext = { install_id: "diff-input", installation_generation: "1", provider_id: "diff-input", plugin_id: diffManifest.plugin_uuid, 
    deployment: "local", grants: diffManifest.permissions.map(item => item.permission), project_id: "project", actor_id: "web-user", requireGrant() {},
    services: { ui: { register() {}, unregister() {}, invalidate(target) { notices.push(target); } } } };
  const app = await createDiffPlugin().start(context), signal = new AbortController().signal;
  const state = app.actions!.find(action => action.capability_id === "diff.state")!;
  await assert.rejects(async () => state.handle({ ...person(["artifact:read"], "project"), async beforeEffect() {} },
    { reference: { version_uuid: "a00f7285-2514-4321-ae88-e9e5647a0912" } }), { code: "diff.invalid", text_key: "diff.error.choose-change" });
  const revoked = new Error("input was revoked");
  await assert.rejects(async () => app.onUpstreamReady!({}, { signal, beforeEffect() { throw revoked; } }), error => error === revoked);
  assert.deepEqual(notices, []);
  await app.onUpstreamReady!({}, { signal, beforeEffect() {} });
  await app.onUpstreamUnavailable!({ binding_id: "binding", code: "binding_removed", message: "Input removed" });
  assert.deepEqual(notices, [undefined, undefined], "both of Diff's views read again");
});

test("Git permission-only changes and renames remain visible in fixed comparisons", () => {
  const content = { workspace: WS, path: ["new.sh"], before_exists: true, after_exists: true, before: "echo hello\n", after: "echo hello\n",
    source: { kind: "comparison", comparison_id: "fixed" }, file_meta: { before_mode: "100644", after_mode: "100755", previous_path: ["old.sh"] } };
  const input = { content, source_plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69", content_version: 2 };
  const view = compareChangeSet(input);
  assert.equal(view.identical, false); assert.equal(view.before?.path, "old.sh"); assert.equal(view.after?.path, "new.sh");
  assert.deepEqual(view.metadata_changes, ["重命名：old.sh → new.sh", "文件权限：新增执行权限（100644 → 100755）", "正文未改变"]);
  assert.ok(view.rows.every(row => row.kind === "equal"));
  const textOnly = { ...content }; delete (textOnly as { file_meta?: unknown }).file_meta;
  assert.equal(compareChangeSet({ ...input, content: textOnly }).identical, true, "a producer that gives only the text gets no invented mode facts");
  for (const file_meta of [{ ...content.file_meta, before_mode: null }, { ...content.file_meta, after_mode: "120000" }, { ...content.file_meta, previous_path: ["..", "escape"] }]) {
    assert.equal(compareChangeSet({ ...input, content: { ...content, file_meta } }).phase, "unavailable");
  }
});

function snapshotInput(text: string, workspace = WS, path = ["a.ts"]) {
  return { content: { workspace, path, text }, source_plugin_id: "4d58cf59-d69d-4fb8-8bfe-246a66520f93", content_version: 1 };
}

test("CRLF 和 LF 是不同的行，不会被悄悄统一", () => {
  const diff = compareTexts("a\r\nb\n", "a\nb\n");
  assert.equal(diff.identical, false);
  const kinds = diff.ops.map((op) => op.kind);
  assert.equal(kinds.includes("delete"), true);
  assert.equal(kinds.includes("insert"), true);
});

test("行尾原样保留，比较结果能还原出两侧原文", () => {
  const before = "one\r\ntwo\nthree";
  const after = "one\r\ntwo changed\nthree\nfour\n";
  const sides = reconstructSides(compareTexts(before, after).ops);
  assert.equal(sides.before, before);
  assert.equal(sides.after, after);
});

test("完全相同时每行都成对，且不谎报 coarse", () => {
  const diff = compareTexts("a\nb\n", "a\nb\n");
  assert.equal(diff.identical, true);
  assert.equal(diff.coarse, false);
  assert.equal(diff.ops.every((op) => op.kind === "equal"), true);
});

test("空文件对空文件是 empty，不是“有差异”", () => {
  const diff = compareTexts("", "");
  assert.equal(diff.identical, true);
  assert.equal(diff.empty, true);
  assert.deepEqual(splitLines(""), []);
});

test("超出步数预算时退成整删整增，但一行都不丢", () => {
  const size = Math.ceil(Math.sqrt(DIFF_STEP_BUDGET)) + 10;
  const before = Array.from({ length: size }, (_, index) => `L${index}`).join("\n");
  const after = Array.from({ length: size }, (_, index) => `R${index}`).join("\n");
  const diff = compareTexts(before, after);
  assert.equal(diff.coarse, true, "预算内比不完就该说自己粗糙");
  const sides = reconstructSides(diff.ops);
  assert.equal(sides.before, before);
  assert.equal(sides.after, after);
});

test("长文本里零散改了几千行，仍逐行对齐，只列改动的行", () => {
  const before = Array.from({ length: 20_000 }, (_, index) => `L${index}`);
  const after = before.map((line, index) => index % 5 === 2 ? `new ${line}` : line);
  const diff = compareTexts(before.join("\n"), after.join("\n"));
  assert.equal(diff.coarse, false);
  assert.equal(diff.ops.filter(op => op.kind === "equal").length, 16_000);
  assert.deepEqual(reconstructSides(diff.ops), { before: before.join("\n"), after: after.join("\n") });
});

test("重复行和挪动的行也按最少改动对齐，两侧原文都能还原", () => {
  const repeated = compareTexts("a\n\nb\n\nc\n", "b\n\nc\n\na\n");
  assert.equal(repeated.ops.filter(op => op.kind === "equal").length, 3);
  assert.deepEqual(reconstructSides(repeated.ops), { before: "a\n\nb\n\nc\n", after: "b\n\nc\n\na\n" });
  // The two sides give the same number of changes whichever is the longer one.
  for (const [before, after] of [["x\na\nb\nc\nd\n", "b\nd\n"], ["b\nd\n", "x\na\nb\nc\nd\n"]] as const) {
    assert.deepEqual(compareTexts(before, after).ops.filter(op => op.kind === "equal").map(op => op.line.text), ["b", "d"]);
  }
});

test("一段连续改动按整段对齐，而不是逐条配对", () => {
  const rows = compareTexts("A\nB\nZ\n", "C\nD\nZ\n").ops.map(textDiffRow);
  const pairs = alignSplitRows(rows);
  const changed = pairs.filter((pair) => pair.left?.kind !== "equal" || pair.right?.kind !== "equal");
  assert.equal(changed.length, 2);
  assert.equal(changed[0]?.left?.text, "A");
  assert.equal(changed[0]?.right?.text, "C");
  assert.equal(changed[1]?.left?.text, "B");
  assert.equal(changed[1]?.right?.text, "D");
});

test("两份快照来自不同工作目录时拒绝比较，并说清为什么", () => {
  const view = compareSnapshots([
    snapshotInput("a\n"),
    snapshotInput("b\n", { workspace_id: "ws-2", name: "另一个" }),
  ]);
  assert.equal(view.mismatch, true);
  assert.deepEqual(view.rows, [], "拒绝了就不该还画出一堆行");
  assert.match(view.message, /不同的项目文件夹/);
});

test("只给一份快照时是“还在等”，不是“出错了”", () => {
  const view = compareSnapshots([snapshotInput("a\n")]);
  assert.equal(view.phase, "waiting");
  assert.equal(view.mismatch, false);
});

test("读不了的快照报 unavailable，并给出下一步", () => {
  const view = compareSnapshots([
    { content: { nonsense: true }, source_plugin_id: "x", content_version: 1 },
    snapshotInput("a\n"),
  ]);
  assert.equal(view.phase, "unavailable");
  assert.match(view.recovery ?? "", /重新指定对比前后的两个文件版本/);
});

test("新建与删除各自标出来，缺的一侧文本被当成空", () => {
  const created = compareChangeSet({
    content: {
      workspace: WS, path: ["new.ts"], before_exists: false, after_exists: true,
      before: "不该被读到", after: "hello\n", source: { kind: "operation", operation_id: "op-1" },
    },
    source_plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69",
    content_version: 3,
  });
  assert.equal(created.created, true);
  assert.equal(created.removed, false);
  assert.equal(created.rows.every((row) => row.kind !== "delete"), true, "新建不该有删除行");

  const removed = compareChangeSet({
    content: {
      workspace: WS, path: ["gone.ts"], before_exists: true, after_exists: false,
      before: "bye\n", after: "", source: { kind: "operation", operation_id: "op-2" },
    },
    source_plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69",
    content_version: 4,
  });
  assert.equal(removed.removed, true);
});

test("生产方给的 diff 是片段，视图明说自己不是整份文件", () => {
  const side = { workspace_id: "w", workspace_name: "w", path: "src/a.ts", source_plugin_id: "c", content_version: 2 };
  const view = compareHunks(null, { before: side, after: { ...side } }, "@@ -1,2 +1,2 @@ fn\n context\n-old\n+new\n");
  assert.equal(view.partial, true, "没接通整份文件就不能假装比了整份文件");
  assert.equal(view.identical, false);
  assert.deepEqual(
    view.rows.map((row) => [row.kind, row.before_number, row.after_number]),
    [["equal", 1, 1], ["delete", 2, undefined], ["insert", undefined, 2]],
  );
});

test("SCC-04: 多文件固定变更保留每次写入，按索引或路径读取一条", () => {
  const change = {
    scope: "run-frozen" as const,
    run_id: "run-8",
    applied: false,
    coverage: "text-reviews" as const,
    origin: { session_id: "s", runtime_session_id: "r", workspace_id: "w", workspace_name: "w" },
    files: [
      { path: "a.ts", kind: "modified" as const, added_lines: 1, removed_lines: 0,
        review: { review_id: "v1", before_text: "a\n", after_text: "a\nb\n", decision: "approved" as const, execution: "applied" as const } },
      { path: "b.ts", kind: "added" as const, added_lines: 1, removed_lines: 0,
        review: { review_id: "v2", before_text: null, after_text: "x\n", decision: "approved" as const, execution: "applied" as const } },
      { path: "a.ts", kind: "deleted" as const, added_lines: 0, removed_lines: 2,
        review: { review_id: "v3", before_text: "a\nb\n", after_text: "", decision: "approved" as const, execution: "applied" as const } },
    ],
  };
  const input = { content: change, source_plugin_id: "c", content_version: 2 };
  const first = compareRunChangeSet(input);
  assert.deepEqual(first.files.map(file => [file.path, file.kind]), [["a.ts", "modified"], ["b.ts", "added"], ["a.ts", "deleted"]]);
  assert.equal(first.before?.path, "a.ts");
  assert.equal(compareRunChangeSet(input, "a.ts").removed, false, "路径取第一次写入");

  const second = compareRunChangeSet(input, "b.ts");
  assert.equal(second.before?.path, "b.ts");
  assert.equal(second.created, true);

  const deleted = compareRunChangeSet(input, "b.ts", 2);
  assert.deepEqual(deleted.before, { workspace_id: "w", workspace_name: "w", path: "a.ts", source_plugin_id: "c", content_version: 2 });
  assert.equal(deleted.removed, true, "显式索引读的是第三条删除");
  assert.equal(deleted.created, false);
  assert.deepEqual(deleted.rows.map(row => [row.kind, row.text]), [["delete", "a"], ["delete", "b"]]);

  const missing = compareRunChangeSet(input, "c.ts");
  assert.equal(missing.phase, "unavailable");
  assert.deepEqual(missing.files, first.files);

  const empty = compareRunChangeSet({ ...input, content: { ...change, files: [] } }, "c.ts");
  assert.equal(empty.phase, "ready");
  assert.equal(empty.message, "本轮没有可查看的文本差异；命令及外部操作请查看执行记录。");
  assert.deepEqual(empty.files, []);
  assert.deepEqual(empty.rows, []);
});

test("hunk 头声明的行数必须和实际行数对得上", () => {
  assert.throws(
    () => parseUnifiedDiff("@@ -1,5 +1,5 @@\n a\n"),
    // R4C3-01: inconsistent hunk counts still refuse before the parsed rows are used.
    (error: unknown) => {
      // DIFF-01: malformed hunks retain the precise reason and cannot be rendered as valid rows.
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "diff.unified.count_mismatch");
      assert.equal(error.text_key, "common.error.diff-incomplete");
      assert.deepEqual(error.text_args, { expectedBefore: 5, expectedAfter: 5, sawBefore: 1, sawAfter: 1 });
      assert.equal(error.kind, "invalid");
      assert.equal(actionHttpStatus(error), 400);
      return true;
    },
  );
  assert.throws(
    () => parseUnifiedDiff("not a diff"),
    (error: unknown) => error instanceof ActionError && error.code === "diff.unified.no_hunks" && error.text_key === "common.error.diff-unreadable",
  );
});

test("缺尾换行的标记不算任何一侧的一行", () => {
  const hunks = parseUnifiedDiff("@@ -1 +1 @@\n-old\n\\ No newline at end of file\n+new\n");
  assert.equal(hunks.length, 1);
  assert.deepEqual(countChangedLines(hunkRows(hunks)), { added: 1, removed: 1 });
});

test("diff 头之前的文件名行被忽略：路径只认变更集声明的那个", () => {
  const hunks = parseUnifiedDiff([
    "diff --git a/x.ts b/x.ts",
    "--- a/x.ts",
    "+++ b/x.ts",
    "@@ -1 +1 @@",
    "-a",
    "+b",
    "",
  ].join("\n"));
  assert.equal(hunks.length, 1);
  assert.equal(hunks[0]?.rows.length, 2);
});

test("每个输入端口都是可选的：没连上也能起来", () => {
  assert.equal((diffManifest.ports?.inputs ?? []).every((port) => port.optional === true), true);
  assert.equal(diffManifest.ports?.input_groups?.length, 3);
  assert.deepEqual(diffManifest.ports?.outputs, []);
});

test("折叠只收起远离改动的未改变行，行号按钮仍在原处可评论", () => {
  const lines = Array.from({ length: 20 }, (_, n) => `line ${n + 1}`);
  const after = lines.map((line, n) => n === 9 ? "changed" : line);
  const view = compareRunChangeSet({ content: { scope: "run-frozen", run_id: "r", applied: true, coverage: "text-reviews", origin: { session_id: "s", runtime_session_id: "r", workspace_id: "w", workspace_name: "w" }, files: [{ path: "a.ts", kind: "modified", added_lines: 1, removed_lines: 1,
    review: { review_id: "v", before_text: lines.join("\n") + "\n", after_text: after.join("\n") + "\n", decision: "approved", execution: "applied" } }] },
  source_plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", content_version: 1 }, undefined, 0);
  const primitives = { escape: (value: unknown) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"), text: diffPageText("zh"), icon: (name: string) => `<svg data-icon="${name}"></svg>` };
  const html = renderDiff({ labels: DIFF_LABELS, view, primitives, line_feedback: true, fold_context: 3, sides: false });
  assert.doesNotMatch(html, /mw-diff-sides/, "宿主已写明文件时不重复对比两侧");
  assert.match(html, /data-diff-unfold="0"[^>]*>.*展开 6 行未改动的内容/, "改动上方离得远的 6 行收起");
  assert.match(html, /data-diff-unfold="1"[^>]*>.*展开 7 行未改动的内容/, "改动下方离得远的 7 行收起");
  assert.equal(html.match(/data-diff-folded=/g)?.length, 13);
  assert.match(html, /data-diff-folded="0" hidden><span class="mw-diff-before"><button[^>]*data-line="1"/, "收起的行仍能按原行号评论");
  assert.doesNotMatch(html, /data-diff-folded="\d+" hidden><span class="mw-diff-before"><button[^>]*data-line="7"/, "改动前后 3 行保持可见");
  const plain = renderDiff({ labels: DIFF_LABELS, view, primitives });
  assert.doesNotMatch(plain, /data-diff-unfold|data-diff-folded/, "不要求折叠时逐行展示");
  assert.match(plain, /mw-diff-sides/);
  const tiny = compareRunChangeSet({ content: { scope: "run-frozen", run_id: "r", applied: true, coverage: "text-reviews", origin: { session_id: "s", runtime_session_id: "r", workspace_id: "w", workspace_name: "w" }, files: [{ path: "b.ts", kind: "modified", added_lines: 1, removed_lines: 1,
    review: { review_id: "w", before_text: "a\nb\nc\nd\ne\n", after_text: "a\nb\nc\nd\nE\n", decision: "approved", execution: "applied" } }] },
  source_plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", content_version: 1 }, undefined, 0);
  assert.doesNotMatch(renderDiff({ labels: DIFF_LABELS, view: tiny, primitives, fold_context: 3 }), /data-diff-unfold/, "少于四行不值得折叠");
});

test("VUX-33 行的几何共用一份：行号列按最长的行号定宽；并排是真的两栏，折叠、正负号与行号评论与统一视图一致", () => {
  const primitives = { escape: (value: unknown) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"), text: diffPageText("zh"), icon: (name: string) => `<svg data-icon="${name}"></svg>` };
  const compare = (before: string, after: string) => compareRunChangeSet({ content: { scope: "run-frozen", run_id: "r", applied: true, coverage: "text-reviews", origin: { session_id: "s", runtime_session_id: "r", workspace_id: "w", workspace_name: "w" }, files: [{ path: "a.ts", kind: "modified", added_lines: 1, removed_lines: 1,
    review: { review_id: "v", before_text: before, after_text: after, decision: "approved", execution: "applied" } }] },
  source_plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", content_version: 1 }, undefined, 0);
  const many = Array.from({ length: 10_020 }, (_, n) => `line ${n + 1}`);
  const wide = compare(many.join("\n") + "\n", many.map((line, n) => n === 10_010 ? "changed" : line).join("\n") + "\n");
  assert.match(renderDiff({ labels: DIFF_LABELS, view: wide, primitives, fold_context: 3 }), /<ol class="mw-diff-rows" style="--diff-digits:5">/, "五位行号的列和四位的一样对齐，不溢出");
  const lines = Array.from({ length: 20 }, (_, n) => `line ${n + 1}`);
  const after = [...lines.slice(0, 9), "changed", "added", ...lines.slice(10)];
  const view = compare(lines.join("\n") + "\n", after.join("\n") + "\n");
  const unified = renderDiff({ labels: DIFF_LABELS, view, primitives, line_feedback: true, fold_context: 3, sides: false });
  const split = renderDiff({ labels: DIFF_LABELS, view: { ...view, mode: "split" }, primitives, line_feedback: true, fold_context: 3, sides: false });
  assert.match(split, /<section class="mw-diff" data-phase="ready" data-group="[^"]*" data-mode="split"/);
  assert.match(split, /<ol class="mw-diff-rows mw-diff-split" style="--diff-digits:2">/);
  const rows = [...split.matchAll(/<li data-kind="(equal|change)"[^>]*>(.*?)<\/li>/g)];
  assert.equal(rows.length, 21, "改动的一对占一行，新增那行另起一行，未改变的各一行");
  for (const [, , cells] of rows) assert.match(cells!, /^<span class="mw-diff-before" data-kind="[^"]+">.*?<\/span><code class="mw-diff-left" data-kind="[^"]+">.*?<\/code><span class="mw-diff-after" data-kind="[^"]+">.*?<\/span><code class="mw-diff-right" data-kind="[^"]+">.*?<\/code>$/, "每行左右各有行号与代码");
  const changed = rows.find(([, kind, cells]) => kind === "change" && cells!.includes("data-line=\"10\""))![2]!;
  assert.match(changed, /<code class="mw-diff-left" data-kind="delete"><span class="mw-diff-sign" aria-label="删除">−<\/span>line 10<\/code>/, "删掉的原行在左");
  assert.match(changed, /<code class="mw-diff-right" data-kind="insert"><span class="mw-diff-sign" aria-label="新增">\+<\/span>changed<\/code>/, "替换它的新行与它同一行在右");
  const added = rows.find(([, , cells]) => cells!.includes(">added</code>"))![2]!;
  assert.match(added, /^<span class="mw-diff-before" data-kind="blank"><\/span><code class="mw-diff-left" data-kind="blank"><\/code>/, "只有一侧的行，另一侧留同高的空位");
  for (const html of [unified, split]) {
    assert.match(html, /展开 6 行未改动的内容/);
    assert.match(html, /展开 7 行未改动的内容/);
    assert.equal(html.match(/<li data-kind="[^"]+" data-diff-folded=/g)?.length, 13, "两种视图收起同样的行");
  }
  assert.equal(split.match(/data-line-side="before"/g)?.length, unified.match(/data-line-side="before"/g)?.length, "并排里修改前的每个行号仍可评论");
  assert.equal(split.match(/data-line-side="after"/g)?.length, unified.match(/data-line-side="after"/g)?.length, "修改后也是");
});

test("没有可比的内容时是共用的空态块：标记、说了什么、下一步，而不是一行小字", () => {
  const primitives = { escape: (value: unknown) => String(value), text: diffPageText("zh"), icon: (name: string) => `<svg data-icon="${name}"></svg>` };
  const waiting = renderDiff({ labels: DIFF_LABELS, view: emptyDiff("snapshots"), primitives });
  assert.equal(waiting, `<div class="mw-empty" data-phase="waiting" data-group="snapshots"><span class="mw-empty__mark"><svg data-icon="git-compare"></svg></span><strong>${primitives.text("diff.waiting.snapshots")}</strong></div>`);
  const gone = renderDiff({ labels: DIFF_LABELS, view: emptyDiff("snapshots", "读不了这两份快照", "unavailable", recoveryMessage("snapshots")), primitives });
  assert.match(gone, /<strong>读不了这两份快照<\/strong><p>返回「项目资料」重新指定对比前后的两个文件版本。<\/p>/);
  assert.match(gone, /data-phase="unavailable"/);
  // With context before it (here, two sides from different workspaces) the block stays under that context.
  const mismatch = renderDiff({ labels: DIFF_LABELS, view: { ...emptyDiff("snapshots", "这两份快照来自不同的工作目录，没法比", "unavailable"), mismatch: true }, primitives });
  assert.match(mismatch, /^<section class="mw-diff" data-phase="unavailable" data-group="snapshots"><ul class="mw-diff-notices"><li>两侧来自不同的项目文件夹<\/li><\/ul><div class="mw-empty">/);
  assert.doesNotMatch(waiting + gone + mismatch, /diff-empty|diff-recovery/);
});

// VUX-33: the Diff page uses the SDK’s plain rows, without colouring or a
// per-line cap. Colouring (and the 40,000-character rule, one long line plain while the rest are coloured a slice a frame)
// is the Coding change reader's: it paints the rows this HTML gives it (`createCodingCodePaint().paintRows`, tests/code-diff-scale.e2e.test.ts).
// What the plugin owes that painter is a whole line: one 120,000-character line in an otherwise normal diff comes out whole, once,
// beside normal rows, with nothing cut and no notice, and it costs no more than the same text in normal lines.
test("VUX-33: one 120,000-character line in a normal diff (under the line-pair budget) reaches the rows whole, with no cap, no notice and no colouring", () => {
  const normal = Array.from({ length: 400 }, (_, index) => `  const value${index} = compute(${index}); // ${index}`);
  let minified = ""; while (minified.length < 120_000) minified += 'function a1(b,c){return b+c*"x"/2}var q={k:1,"s":[1,2,3]};';
  const after = normal.map((line, index) => index % 10 === 3 ? line.replace("compute", "measure") : line).toSpliced(200, 0, minified);
  const view = compareRunChangeSet({ content: { scope: "run-frozen", run_id: "r", applied: true, coverage: "text-reviews", origin: { session_id: "s", runtime_session_id: "r", workspace_id: "w", workspace_name: "w" }, files: [{ path: "a.ts", kind: "modified", added_lines: 41, removed_lines: 40,
    review: { review_id: "v", before_text: normal.join("\n") + "\n", after_text: after.join("\n") + "\n", decision: "approved", execution: "applied" } }] },
  source_plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", content_version: 1 }, undefined, 0);
  const primitives = { escape: (value: unknown) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"), text: diffPageText("zh"), icon: (name: string) => `<svg data-icon="${name}"></svg>` };
  const started = performance.now();
  const html = renderDiff({ labels: DIFF_LABELS, view, primitives, line_feedback: true, fold_context: 3, sides: false });
  const spent = performance.now() - started;
  assert.ok(!view.partial, "the long line does not make the comparison partial");
  assert.ok(!view.coarse, "nor coarse");
  assert.equal(view.rows.filter((row) => row.text.length === minified.length).length, 1, "the whole line is one row");
  assert.equal(html.split(minified.replace(/"/g, "&quot;")).length - 1, 1, "and it is written whole, once");
  assert.doesNotMatch(html, /tok-/, "the plugin colours nothing: that is the reader's painter");
  assert.ok(spent < 1_000, `rendering ${html.length} characters took ${Math.round(spent)} ms`);
});

test("P1-9: Diff keeps a file with its visible source until it becomes unavailable and binds folds to lifetime.signal", async () => {
  const lifetimeController = new AbortController();
  const visibleController = new AbortController();
  const bodyEvents = new EventTarget();
  const bodyListeners: Array<{ type: string; signal?: AbortSignal }> = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const refreshes: Array<(event: { signal?: AbortSignal }) => Promise<void>> = [];
  let lastHtml = "";
  const note = { textContent: "", append() {} };
  const refreshBtn = { disabled: false, matches: () => false };
  class CopyButton {
    disabled = false;
    matches() { return false; }
    cloneNode() { return new CopyButton(); }
    replaceWith(next: CopyButton) { copyBtn = next; }
  }
  let copyBtn = new CopyButton();
  const list = Object.assign(new EventTarget(), { scrollTop: 0 });
  const sourcesEl = { innerHTML: "", hidden: true };
  const body = {
    get innerHTML() { return lastHtml; },
    set innerHTML(value: string) { lastHtml = value; },
    setAttribute() {},
    addEventListener(type: string, fn: EventListenerOrEventListenerObject, opts?: AddEventListenerOptions | boolean) {
      bodyListeners.push({ type, signal: opts && typeof opts === "object" ? opts.signal : undefined });
      bodyEvents.addEventListener(type, fn, opts);
    },
    dispatchEvent: (event: Event) => bodyEvents.dispatchEvent(event),
    replaceChildren() { lastHtml = ""; },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const root = {
    dataset: {},
    setAttribute() {},
    innerHTML: "",
    querySelector: (selector: string) =>
      selector === "[data-companion-list]" ? list
        : selector === "[data-companion-refresh]" ? refreshBtn
        : selector === "[data-diff-copy]" ? copyBtn
        : selector === "[data-companion-content]" ? body
          : selector === "[data-companion-status]" ? note
            : selector === "[data-diff-sources]" ? sourcesEl
              : null,
  };

  const snapView: DiffView = {
    ...compareSnapshots([snapshotInput("first saved draft\n"), snapshotInput("revised draft\n")]),
    group: "snapshots",
  };
  const edits = [
    { path: "a.ts", kind: "modified", added_lines: 1, removed_lines: 1, review: { review_id: "v1", before_text: "a\n", after_text: "proposal one\n", decision: "rejected", execution: "not-applied" } },
    { path: "a.ts", kind: "modified", added_lines: 1, removed_lines: 1, review: { review_id: "v2", before_text: "a\n", after_text: "proposal two\n", decision: "approved", execution: "applied" } },
    { path: "b.ts", kind: "modified", added_lines: 1, removed_lines: 1, review: { review_id: "v3", before_text: "b\n", after_text: "B\n", decision: "approved", execution: "applied" } },
  ] as const;
  let fileCount: number = edits.length, changeSetReady = true, snapshotsReady = true, newestSnapshot = false, copied = "";
  const changeSetView = (index: number): DiffView => compareRunChangeSet({
    content: {
      scope: "run-frozen", run_id: "r1", applied: false, coverage: "text-reviews",
      origin: { session_id: "s1", runtime_session_id: "r1", workspace_id: "ws-1", workspace_name: "Shop" },
      files: edits.slice(0, fileCount),
    },
    source_plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", content_version: 1,
  }, undefined, index);
  let hold: Promise<void> | undefined;
  const requests: string[] = [];
  const sourcesNow = (): DiffSource[] => [
    { group: "snapshots", ready: snapshotsReady, pinned: snapshotsReady ? ["before", "after"] : ["before"], pinned_at: newestSnapshot ? "2026-12-20T02:00:00.000Z" : "2026-12-20T00:00:00.000Z" },
    { group: "change-set", ready: changeSetReady, pinned: changeSetReady ? ["changeset"] : [], ...(changeSetReady ? { pinned_at: "2026-12-20T01:00:00.000Z" } : {}) },
  ];
  const request = Object.assign(async (url: string) => {
    requests.push(url);
    const parsed = new URL(url, "http://diff.test");
    const group = parsed.searchParams.get("group");
    if (group === "change-set") {
      const view = changeSetReady ? changeSetView(Number(parsed.searchParams.get("change_index"))) : emptyDiff("change-set");
      return JSON.parse(JSON.stringify({ view, sources: sourcesNow() }));
    }
    if (hold) await hold;
    return JSON.parse(JSON.stringify({ view: snapshotsReady ? snapView : emptyDiff("snapshots"), sources: sourcesNow() }));
  }, { show: (_node: unknown, error: unknown) => { throw error; } });

  const settle = async () => { for (let i = 0; i < 12; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  const context = createContext({
    window: { innerWidth: 1200, molisCopy(_button: unknown, patch: string) { copied = patch; } },
    setTimeout, clearTimeout,
    AbortSignal,
    document: {
      documentElement: { lang: "en" },
      createElement: () => ({ className: "", innerHTML: "", querySelector: () => null, querySelectorAll: () => [] }),
      createTextNode: (text: string) => text,
    },
    molisWorkRequest: request,
  });
  runInContext(pageTextScript("en", "diff"), context);
  const factory = runInContext(pageClientScript("diff"), context);
  try {
    factory({
      root,
      pluginId: DIFF_PLUGIN_ID,
      pluginRoute: (path: string) => path,
      messages: { send() {} },
      onRefresh(fn: (event: { signal?: AbortSignal }) => Promise<void>) { refreshes.push(fn); return () => {}; },
      mountPluginClient: () => ({
        alive: true,
        visible: true,
        signal: lifetimeController.signal,
        own() { return () => {}; },
        listen(target: unknown, type: string, cb: (event: unknown) => void) {
          if (target === root) listeners.set(type, cb);
        },
        assertCurrent() { visibleController.signal.throwIfAborted(); },
        whenVisible(read: (signal: AbortSignal) => void) { read(visibleController.signal); return () => {}; },
      }),
    });
    await settle();

    assert.equal(bodyListeners.length, 1);
    assert.equal(bodyListeners[0]?.type, "click");
    assert.equal(bodyListeners[0]?.signal, lifetimeController.signal, "the fold controls receive lifetime.signal");

    // Before an explicit choice we follow the newest ready source.
    assert.match(lastHtml, /data-group="change-set"/);
    assert.equal(sourcesEl.hidden, false);
    const refresh = () => refreshes[0]!({ signal: visibleController.signal });
    newestSnapshot = true;
    await refresh();
    assert.match(lastHtml, /data-group="snapshots"/);
    newestSnapshot = false;
    await refresh();
    const text = diffPageText("en");
    assert.ok(lastHtml.includes("proposal one") && lastHtml.includes(text("diff.review.rejected")));
    const click = (selector: string, dataset = {}) => listeners.get("click")!({
      target: { closest: (sel: string) => sel !== selector ? null : selector === "[data-diff-copy]" ? copyBtn : { dataset } },
    });
    const secondFile = () => click('[data-action="code.show-file"]', { changeIndex: "1" });
    const checkSecond = async () => {
      await settle();
      assert.ok(lastHtml.includes("proposal two") && lastHtml.includes(text("diff.review.applied")));
      copied = "";
      click("[data-diff-copy]");
      assert.ok(copied.includes("+proposal two\n") && !copied.includes("proposal one"));
    };
    click('[data-action="code.show-file"]', { changeIndex: "2" });
    assert.equal(copyBtn.disabled, true, "the header must not offer the previous patch during a file switch");
    assert.ok(note.textContent.includes("b.ts"), "the page identifies the pending file");
    await settle();
    assert.equal(copyBtn.disabled, false, "the new file can be copied");
    assert.equal(note.textContent, "");
    secondFile();
    await checkSecond();
    newestSnapshot = true;
    await refresh();
    await checkSecond();
    click("[data-diff-source]", { diffSource: "change-set" });
    await checkSecond();
    listeners.get("molis-work:select-item")!({ detail: { view: "change-set" }, preventDefault() {} });
    await checkSecond();
    fileCount = 1;
    await refresh();
    assert.ok(lastHtml.includes("proposal one") && lastHtml.includes(text("diff.review.rejected")));
    fileCount = edits.length;
    await refresh();
    const reply = Promise.withResolvers<void>();
    hold = reply.promise;
    click("[data-diff-source]", { diffSource: "snapshots" });
    await settle();
    assert.ok(lastHtml.includes("proposal one"));
    hold = undefined;
    secondFile(); // The change list is still on screen while the source switch is in flight.
    await checkSecond();
    reply.resolve();
    await checkSecond();

    // Now change-set becomes unavailable while snapshots stays ready. Refreshing must clear stale chosen and load snapshots at index 0.
    changeSetReady = false;
    requests.length = 0;
    assert.equal(refreshes.length, 1);
    await refreshes[0]!({ signal: new AbortController().signal });
    await settle();

    assert.deepEqual(requests, ["/state?change_index=1&group=change-set", "/state?change_index=0&group=snapshots"]);
    assert.equal(sourcesEl.hidden, true, "single remaining ready source hides switcher");
    assert.match(lastHtml, /data-group="snapshots"/, "falls back to remaining ready snapshots source");
    assert.match(lastHtml, /data-phase="ready"/, "not trapped on empty waiting page");

    // No other source is ready. Return to the project's default on this refresh, with its specific next step.
    changeSetReady = true;
    snapshotsReady = false;
    await refresh();
    secondFile();
    await checkSecond();
    changeSetReady = false;
    await refresh();
    assert.ok(lastHtml.includes(text("diff.empty.need-after")));
    snapshotsReady = true;
    await refresh();
    assert.ok(lastHtml.includes("first saved draft") && lastHtml.includes("revised draft"));

    // Aborting lifetime.signal removes the fold click listener on body.
    lifetimeController.abort();
    let foldQueried = false;
    const unfoldEvent = new Event("click");
    Object.defineProperty(unfoldEvent, "target", {
      value: { closest: () => { foldQueried = true; return null; } },
    });
    body.dispatchEvent(unfoldEvent);
    assert.equal(foldQueried, false, "aborted lifetime disconnects the fold controls");
  } finally {
    lifetimeController.abort();
    visibleController.abort();
  }
});
