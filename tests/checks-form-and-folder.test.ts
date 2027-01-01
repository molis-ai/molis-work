// What the settings' form asks to keep of a hook taken over from a file, and how a folder's files are told apart from a folder without Git (115-3).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { folderState } from "@molis-ai/molis-work-app-local-host/testing";
import { checkFromForm, formOf, renderChecksList, renderRepositoryAsk } from "@molis-ai/molis-work-app-workbench/testing";
import type { AgentCheckInput, AgentCheckRow, AgentChecksView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";

const inWords = <T>(locale: "zh" | "en" | "ja", job: () => T) => withPagePacks(locale, [shippedPagePack("workbench", locale)], job);
const words = (html: string) => html.replace(/<[^>]+>/gu, " ").replace(/\s+/gu, " ");

test("a hook keeps the tools its file named only while it is about the same steps", () => {
  const row: AgentCheckRow = { check_id: "guard", display_name: "Guard", when: "before-step", steps: "command", matcher: "Bash", command: "exit 2", origin: "own", on: true }, form = formOf(row);
  assert.equal(checkFromForm({ ...form, command: "exit 1" }).matcher, "Bash");
  for (const other of [{ steps: "edit" }, { steps: "all" }, { when: "after-changes" }] as const) assert.equal(checkFromForm({ ...form, ...other }).matcher, undefined, JSON.stringify(other));
  assert.equal(checkFromForm({ ...form, steps: "command" }).matcher, "Bash", "back where it was, it is what it was");
  const after = formOf({ ...row, when: "after-changes", matcher: "Write" });
  assert.deepEqual([checkFromForm(after).matcher, checkFromForm({ ...after, when: "before-step" }).matcher], ["Write", undefined]);
  // An ending without its dot gets one; a whole file name is kept as written, for whoever keeps it to refuse.
  assert.deepEqual(checkFromForm({ ...after, files: "ts, *.tsx package.json" }).files, [".ts", ".tsx", "package.json"]);
});

test("the card says what of a repository's check is another than it was, at every moment, and offers a look only where there is a list", () => {
  const card = (was: Partial<AgentCheckInput>, now: Partial<AgentCheckInput>, look = true) => {
    const base = { display_name: "Audit", command: "sh audit.sh", when: "step-failed" as const };
    return inWords("zh", () => renderRepositoryAsk({ rows: [{ ...base, ...now, check_id: "audit", origin: "repository", on: false, unseen: true, was: { ...base, ...was } }], busy: false, look }));
  };
  const changes = (...of: Parameters<typeof card>) => [...card(...of).matchAll(/<dt>([^<]*)<\/dt><dd><del>([^<]*)<\/del> <ins>([^<]*)<\/ins>/gu)].map(([, ...found]) => found);
  for (const when of ["step-failed", "conversation", "after-changes"] as const) assert.deepEqual(changes({ when, matcher: "Bash" }, { when }), [["匹配规则", "Bash", "不限"]], when);
  assert.deepEqual(changes({ when: "before-step", steps: "edit", matcher: "Write" }, { when: "before-step", steps: "edit", matcher: "Write|Edit" }), [["适用步骤", "修改文件，只限 Write", "修改文件"]]);
  assert.deepEqual(changes({ when: "before-step", steps: "edit", matcher: "Write|Edit" }, { when: "before-step", steps: "edit", matcher: "Edit|Write" }), [["匹配规则", "Write|Edit", "Edit|Write"]], "written another way is still said");
  assert.deepEqual(changes({ timeout_ms: 5000 }, {}), [["超时限制", "5 秒", "不限时"]]);
  assert.match(words(card({ timeout_ms: 5000 }, {})), /「Audit」的配置已变更，已暂停运行/);
  assert.match(words(card({ command: "sh old.sh" }, {})), /「Audit」的命令已变更，已暂停运行/);
  const fresh = (look: boolean) => inWords("zh", () => words(renderRepositoryAsk({ rows: ["a", "b"].map(id => ({ check_id: id, display_name: id, command: id, when: "after-changes" as const, origin: "repository" as const, on: false, unseen: true as const })), busy: false, look })));
  assert.match(fresh(true), /逐条选择/); assert.doesNotMatch(fresh(false), /逐条选择/);
});

test("while hooks.json cannot be read the list says that its checks before a step block it, in every language", () => {
  const row = (when: AgentCheckRow["when"]): AgentCheckRow => ({ check_id: when, display_name: when, command: "x", when, origin: "repository", on: true, unread: true });
  const view = (checks: AgentCheckRow[]): AgentChecksView => ({ folders: [], folder: { workspace_id: "w", name: "app", read_only: false }, checks, sandboxed: true, broken: { line: 4, text: '"hooks": <' } });
  const list = (locale: "zh" | "en" | "ja", checks: AgentCheckRow[]) => inWords(locale, () => renderChecksList({ view: view(checks), picked: new Set(), busy: false }));
  assert.ok(list("zh", [row("before-step")]).includes("&quot;hooks&quot;: &lt;"), "the line itself, escaped");
  assert.match(words(list("zh", [row("before-step"), row("after-changes")])), /第 4 行格式有误。已开启的「执行步骤前」检查会暂停对应步骤.*配置文件无法读取，将暂停此步骤.*配置文件无法读取，暂不运行/);
  assert.match(words(list("zh", [row("after-changes")])), /其中的检查已暂停运行/);
  const english = words(list("en", [row("before-step")]));
  assert.match(english, /will pause that step/); assert.doesNotMatch(english, /on hold/, "elsewhere on the page that is a check that does not run");
  assert.match(words(list("ja", [row("before-step")])), /保留/);
});

test("a folder in no Git repository is told apart from one whose files could not be listed", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "folder-state-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ["plain", "repository/inner", "broken/.git"]) await mkdir(join(root, name), { recursive: true });
  await writeFile(join(root, "repository/inner/a.ts"), "1;\n");
  execFileSync("git", ["init", "-q"], { cwd: join(root, "repository") });
  assert.equal(await folderState(join(root, "plain")), "no-git");
  const listed = await folderState(join(root, "repository/inner"));
  assert.deepEqual(listed instanceof Map && [...listed.keys()], ["a.ts"]);
  assert.equal(await folderState(join(root, "broken")), undefined);
});
