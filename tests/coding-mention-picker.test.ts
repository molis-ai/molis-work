import assert from "node:assert/strict";
import test from "node:test";
import type { WorkspaceSymbols } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { codingMentions, type WorkspaceEntry } from "../plugins/native/coding/src/browser/mentions.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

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
