import assert from "node:assert/strict";
import test from "node:test";
import { workspaceFileIndex } from "@molis-ai/molis-work-plugin-coding";
import { codeTokens, codeLanguage, diffRowTokens } from "@molis-ai/molis-work-plugin-sdk/highlight";

const kinds = (text: string, language: string) => codeTokens(text, language).filter(([kind]) => kind).map(([kind, value]) => `${kind}:${value}`);

test("语法高亮只切分文本并标注种类，不产出任何标记；常见语言各得其所", () => {
  assert.deepEqual(kinds('export function f(a: string) { return "x" + 1; } // done', "ts"),
    ["keyword:export", "keyword:function", "function:f", "operator::", "keyword:string", "keyword:return", 'string:"x"', "operator:+", "number:1", "comment:// done"]);
  assert.deepEqual(kinds('{"name": "a", "n": 2, "ok": true}', "json"), ['property:"name"', "operator::", 'string:"a"', 'property:"n"', "operator::", "number:2", 'property:"ok"', "operator::", "keyword:true"]);
  assert.deepEqual(kinds("def run(x):\n    # note\n    return None", "python"), ["keyword:def", "function:run", "operator::", "comment:# note", "keyword:return", "keyword:None"]);
  assert.deepEqual(kinds("+ added\n- removed\n@@ -1 +1 @@\n", "diff"), ["inserted:+ added\n", "deleted:- removed\n", "meta:@@ -1 +1 @@\n"]);
  assert.deepEqual(kinds('<a href="x">hi</a>', "html"), ["tag:<a", "attribute: href", 'string:"x"', "tag:>", "tag:</a>"]);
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

// 62-4B-1a: an `@` is the person's structured pick, sent as its exact reference and read by the platform as the round starts; Coding
// no longer reads references out of the words (decisions 90, 91). Removed with that: the tests of typed `@path`, `@"quoted name"` and
// bare names, of attaching a file, a folder listing or a definition into the task, of Coding's own budget for them, and of which part of
// the text could name files. Their reading is the platform's now (tests/agent-host-picked-materials.test.ts, tests/system-materials-actions.test.ts),
// under the platform's limits for picks; choosing them is the picker's (tests/coding-mention-picker.test.ts).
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



