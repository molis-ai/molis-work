import { fencedMaterialText, joinMaterialText, MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { requestData } from "./coding-request-data.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mentionedPaths, attachMentions, workspaceFileIndex } from "@molis-ai/molis-work-plugin-coding";
import { codeTokens, codeLanguage, diffRowTokens } from "@molis-ai/molis-work-plugin-sdk/highlight";

const kinds = (text: string, language: string) => codeTokens(text, language).filter(([kind]) => kind).map(([kind, value]) => `${kind}:${value}`);

const unexpectedSymbols = async (): Promise<never> => { throw new Error("File mentions must not start a language service"); };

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

test("ARCV-16 @ 提到的文件：只认词首的路径，不认邮箱；发送时附上当时的内容，读不到的说明原因，且不计入“你写的话”", async () => {
  assert.deepEqual(mentionedPaths('查看 @预算.md @"budget draft.md" @"🦊-归档.md"'), ["预算.md", "budget draft.md", "🦊-归档.md"]);
  assert.deepEqual(mentionedPaths("看看 @src/streaks.ts 和 @README.md，联系 me@example.com，@../secret 不算"), ["src/streaks.ts", "README.md"]);
  const reads: string[] = [];
  const read = async (query: { path: readonly string[]; kind: string }) => { reads.push(query.kind + ":" + query.path.join("/"));
    return query.path.join("/") === "src/streaks.ts" ? { outcome: "text" as const, text: "export const a = 1;\n", fingerprint: "f" } : { outcome: "missing" as const }; };
  const { task, attached } = await attachMentions(read as never, "w", "看看 @src/streaks.ts 和 @docs/gone.md", unexpectedSymbols);
  assert.deepEqual(attached, ["src/streaks.ts"]); assert.deepEqual(reads, ["text:src/streaks.ts", "text:docs/gone.md", "directory:docs/gone.md"], "a path that is not a readable file is tried as a folder once");
  assert.ok(task.startsWith("看看 @src/streaks.ts 和 @docs/gone.md" + "\n\n"));
  assert.deepEqual(requestData(task, "workspace_mentions")[0], { path: "src/streaks.ts", text: "export const a = 1;\n", omitted: 0, total_lines: 2 });
  assert.deepEqual(requestData(task, "workspace_mentions").at(-1), { path: "docs/gone.md", unavailable: "missing" });
  const big = await attachMentions((async () => ({ outcome: "text", text: "x\n".repeat(20_000), fingerprint: "f" })) as never, "w", "@big.txt", unexpectedSymbols);
  reads.length = 0;
  const resumed = await attachMentions(read as never, "w", "任务 @src/streaks.ts\n回执里引用 @private.txt", unexpectedSymbols, "任务 @src/streaks.ts");
  assert.deepEqual(reads, ["text:src/streaks.ts"]);
  assert.deepEqual(resumed.attached, ["src/streaks.ts"]);
  const controller = new AbortController();
  let attempts = 0;
  await assert.rejects(attachMentions(async () => {
    attempts++; controller.abort(); throw controller.signal.reason;
  }, "w", "@first.ts @second.ts", unexpectedSymbols, "@first.ts @second.ts", controller.signal), { name: "AbortError" });
  assert.equal(attempts, 1, "cancelling the file read must not start a fallback or read another path");
  const clipped = requestData(big.task, "workspace_mentions")[0];
  assert.ok(clipped.omitted > 0);
  assert.equal(clipped.total_lines, 20_001);
  assert.equal(clipped.text.length + clipped.omitted, 40_000);
});

test("@ 提到的文件：裸名字在工作区根目录直接读，读到就附上；带 . 或 / 的路径维持原行为", async () => {
  // (b) @Makefile 在工作区唯一命中时被附上
  {
    const reads: string[] = [];
    const read = async (query: { path: readonly string[]; kind: string }) => {
      reads.push(query.path.join("/"));
      return query.path.join("/") === "Makefile"
        ? { outcome: "text" as const, text: "all:\n\ttrue\n", fingerprint: "f" }
        : { outcome: "missing" as const };
    };
    const { task, attached } = await attachMentions(read as never, "w", "看一下 @Makefile", unexpectedSymbols);
    assert.deepEqual(attached, ["Makefile"]);
    assert.deepEqual(reads, ["Makefile"]);
    assert.equal(requestData(task, "workspace_mentions")[0].text, "all:\n\ttrue\n");
    assert.ok(task.startsWith("看一下 @Makefile" + "\n\n"));
  }
  // (c) @Makefile 歧义（工作区里同名多份）→ 默默丢弃，不附、不写说明
  {
    const reads: string[] = [];
    const read = async (query: { path: readonly string[]; kind: string }) => {
      reads.push(query.path.join("/"));
      return { outcome: "missing" as const };
    };
    const { task, attached } = await attachMentions(read as never, "w", "看一下 @Makefile", unexpectedSymbols);
    assert.deepEqual(attached, []);
    assert.equal(task, "看一下 @Makefile");
    assert.deepEqual(reads, ["Makefile", "Makefile"], "tried as a text file, then once as a folder");
  }
  // (d) @todo 不在工作区根目录 → 默默丢弃，read 仍会调用一次，但不写说明、不附上
  {
    const reads: string[] = [];
    const read = async (query: { path: readonly string[]; kind: string }) => {
      reads.push(query.path.join("/"));
      return { outcome: "missing" as const };
    };
    const { task, attached } = await attachMentions(read as never, "w", "提一下 @todo", unexpectedSymbols);
    assert.deepEqual(attached, []);
    assert.deepEqual(reads, ["todo", "todo"], "tried as a text file, then once as a folder");
    assert.equal(task, "提一下 @todo", "没有任何可附内容时原样返回任务");
  }
  // (f) 带 / 的路径 @docs/gone.md 在工作区里没有 → 仍按原行为输出"工作区里没有这个文件"说明
  {
    const reads: string[] = [];
    const read = async (query: { path: readonly string[]; kind: string }) => {
      reads.push(query.path.join("/"));
      return { outcome: "missing" as const };
    };
    const { task, attached } = await attachMentions(read as never, "w", "看一下 @docs/gone.md", unexpectedSymbols);
    assert.deepEqual(attached, []);
    assert.deepEqual(reads, ["docs/gone.md", "docs/gone.md"], "tried as a text file, then once as a folder");
    assert.deepEqual(requestData(task, "workspace_mentions").at(-1), { path: "docs/gone.md", unavailable: "missing" });
  }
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

test("@ 一个目录时附上它这一层的列表，子目录标上 /；索引里也列出目录", async () => {
  const read = async (query: { path: readonly string[]; kind: string }) => {
    const path = query.path.join("/");
    if (query.kind === "directory" && path === "src") return { outcome: "directory" as const, truncated: false, entries: [
      { name: "streaks.ts", kind: "file", path: ["src", "streaks.ts"] }, { name: "lib", kind: "directory", path: ["src", "lib"] }, { name: "habits.ts", kind: "file", path: ["src", "habits.ts"] }] };
    if (query.kind === "directory" && path === "") return { outcome: "directory" as const, truncated: false, entries: [{ name: "src", kind: "directory", path: ["src"] }, { name: "README.md", kind: "file", path: ["README.md"] }] };
    if (query.kind === "directory" && path === "src/lib") return { outcome: "directory" as const, truncated: false, entries: [] };
    return { outcome: "unsupported" as const };
  };
  const { task, attached } = await attachMentions(read as never, "w", "看看 @src/ 里有什么", unexpectedSymbols);
  assert.deepEqual(attached, ["src/"]);
  assert.deepEqual(requestData(task, "workspace_mentions")[0], { directory: "src/", entries: ["lib/", "habits.ts", "streaks.ts"], truncated: false });
  const bare = await attachMentions(read as never, "w", "@src 下面的文件", unexpectedSymbols);
  assert.deepEqual(bare.attached, ["src/"], "a bare folder name is attached too");
  const index = await workspaceFileIndex(read as never, "w");
  assert.deepEqual(index.files, ["README.md", "src/", "src/habits.ts", "src/lib/", "src/streaks.ts"]);
});

test("a symbol mention uses the service range in the same file revision and keeps the original request", async () => {
  const source = "ignored\r\n前 定義の本文 後\r\nignored";
  const read = async () => ({ outcome: "text" as const, text: source, fingerprint: "current" });
  const symbol = { name: "定義", range: { start: { line: 1, character: 2 }, end: { line: 1, character: 7 } } };
  const input = "確認 @src/実験.custom#定義";
  const attach = (fingerprint: string) => attachMentions(read, "w", input, async () => ({ outcome: "symbols", fingerprint, symbols: [symbol] }));
  const result = await attach("current");
  assert.deepEqual(result.attached, ["src/実験.custom#定義"]);
  assert.ok(result.task.startsWith(input + "\n\n"));
  assert.ok(result.task.includes("定義の本文"));
  assert.ok(!result.task.includes("ignored"));
  assert.deepEqual((await attach("stale")).attached, []);
  const refused = await attachMentions(read, "w", input, async () => { throw new Error("Permission revoked"); });
  assert.deepEqual(refused.attached, []);
  assert.ok(refused.task.startsWith(input + "\n\n"));
});

test("after folder attachments use the available space, a long symbol remains a reference", async () => {
  const names = Array.from({ length: 200 }, (_, i) => "file-" + i + "-".repeat(200));
  const definition = "definition-body".repeat(8_000);
  const read = async (query: { path: readonly string[]; kind: string }) => {
    if (query.kind === "directory") return { outcome: "directory" as const, truncated: false,
      entries: names.map(name => ({ name, path: [...query.path, name], kind: "file" as const })) };
    return query.path[0] === "long.custom" ? { outcome: "text" as const, fingerprint: "current", text: definition } : { outcome: "missing" as const };
  };
  const result = await attachMentions(read, "workspace", "@one/ @two/ @long.custom#long", async () => ({
    outcome: "symbols", fingerprint: "current", symbols: [{ name: "long", range: { start: { line: 0, character: 0 }, end: { line: 0, character: definition.length } } }],
  }));
  assert.deepEqual(result.attached, ["one/", "two/"]);
  assert.ok(result.task.includes("@long.custom#long"));
  assert.ok(!result.task.includes("definition-body"));
});

test("only the request may name workspace files, and a missing mention still carries a material receipt", async () => {
  const words = "📖  Check @absent.ts\r\n", selection = fencedMaterialText({ source: "supplement", selection: "Open @unselected.ts" });
  const combined = joinMaterialText(words, "\n", selection);
  const seen: string[] = [];
  const result = await attachMentions(async query => {
    seen.push(query.path.join("/"));
    return { outcome: "missing" };
  }, "w", combined, unexpectedSymbols);
  assert.deepEqual(seen, ["absent.ts", "absent.ts"], "file and directory checks stay on the named workspace path");
  assert.deepEqual(result.attached, []);
  assert.deepEqual(requestData(result.task, "workspace_mentions"), [{ path: "absent.ts", unavailable: "missing" }]);
  const prefix = combined.text + "\n\n";
  assert.equal(result.task.slice(0, prefix.length), prefix);
  assert.deepEqual(result.material_notice_offsets, [words.length + 1, prefix.length]);
  assert.equal(result.task.slice(prefix.length).split("\n")[0], MATERIALS_NOTICE.body);
});
