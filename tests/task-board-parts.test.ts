import assert from "node:assert/strict";
import test from "node:test";
import { sanitizePluginFrameStyleFeatures } from "@molis-ai/molis-work-contracts/platform/ui";
import { pluginFrameServedStylesheet } from "@molis-ai/molis-work-app-workbench";
import { foldTaskLines, renderRecordPath, renderRecordTabs, renderTaskBoard, taskIsLive, type TaskLine, type TaskLineState } from "@molis-ai/molis-work-plugin-sdk/ui";

const line = (id: string, state: TaskLineState, more: Partial<TaskLine> = {}): TaskLine => ({ id, name: id, state, stateLabel: state, opens: state !== "queued", ...more });
const ids = (lines: readonly TaskLine[]): string[] => lines.flatMap(one => [one.id, ...ids(one.children ?? [])]);
const fold = (lines: readonly TaskLine[], opened?: Record<string, boolean>) => foldTaskLines(lines, { ...(opened ? { opened } : {}), finished: count => `done ${count}`, finishedLabel: "done" });
const job = [
  line("map", "done", { phase: true, children: [line("map-1", "done"), line("map-2", "done")] }),
  line("build", "running", { phase: true, note: "3/5", children: [line("a", "done"), line("b", "done"), line("c", "done"), line("api", "running", { children: [line("field", "done"), line("migrate", "running")] }), line("rest", "queued")] }),
  line("release", "queued", { phase: true, children: [line("release-1", "queued")] }),
];

test("a long job opens only the part under way and folds a run of more than two finished tasks to one line", () => {
  const folded = fold(job);
  assert.deepEqual(ids(folded), ["map", "build", "build+", "api", "field", "migrate", "rest", "release"]);
  assert.equal(folded[1]!.children![0]!.name, "done 3");
  // Two finished tasks stay as they are; a part with a question deep inside it opens too.
  assert.deepEqual(ids(fold([line("x", "running", { children: [line("1", "done"), line("2", "done"), line("3", "running")] })])), ["x", "1", "2", "3"]);
  assert.deepEqual(ids(fold([line("x", "queued", { children: [line("y", "queued", { children: [line("ask", "waiting")] })] })])), ["x", "y", "ask"]);
  assert.equal(taskIsLive(job[0]!), false);
});

test("what the person opened or closed by hand wins over what the job is doing", () => {
  assert.deepEqual(ids(fold(job, { map: true, "build+": true })), ["map", "map-1", "map-2", "build", "a", "b", "c", "api", "field", "migrate", "rest", "release"]);
  assert.deepEqual(ids(fold(job, { build: false })), ["map", "build", "release"]);
  assert.equal(job[1]!.children!.length, 5, "folding returns new lines and leaves the board's own");
});

test("a task that has not started is not a control, the open one is current, and names are text", () => {
  const html = renderTaskBoard({ label: "Tasks", lines: [line("<b>", "running", { current: true, worker: { icon: "edit", tone: "purple" }, note: "2 min" }), line("later", "queued")] });
  assert.match(html, /<button type="button" class="mw-task-line" aria-current="true"[^>]*data-task="&lt;b&gt;"/u);
  assert.match(html, /<div class="mw-task-line" data-task="later"/u);
  assert.doesNotMatch(html, /<b>/u);
  assert.match(html, /role="img" aria-label="running"/u);
});

test("only the innermost running task turns, and a stage that heads its tasks has no mark of its own", () => {
  const html = renderTaskBoard({ label: "Tasks", lines: fold(job) });
  const row = (id: string) => new RegExp(`data-task="${id.replace("+", "\\+")}"[^>]*>(.*?)</(?:button|div)>`, "u").exec(html)![1]!;
  assert.doesNotMatch(row("build"), /mw-task-mark/u);
  assert.match(row("api"), /mw-task-mark[^>]*data-still/u);
  assert.doesNotMatch(row("migrate"), /data-still/u);
});

test("a board that could not be read says so with a way to read it again, and draws no lines", () => {
  const html = renderTaskBoard({ label: "Tasks", lines: job, failure: { text: "Couldn't read", action: "<button>Again</button>" } });
  assert.match(html, /role="status">Couldn&#039;t read<\/p><div><button>Again/u);
  assert.doesNotMatch(html, /mw-task-line/u);
});

test("the path goes back to steps that have a record and ends on the open one; tabs say which is open", () => {
  const path = renderRecordPath({ label: "Path", steps: [{ label: "Guide", attrs: { "data-go": "" } }, { label: "Build" }, { label: "Tests", attrs: { "data-go": "t" } }] });
  assert.match(path, /<button type="button" data-go="">Guide<\/button>/u);
  // Words that may be cut short take keyboard focus, so the shared tip can show them whole.
  assert.match(path, /<li><span tabindex="0">Build<\/span><\/li>/u);
  assert.match(path, /<span aria-current="page" tabindex="0">Tests<\/span>/u);
  const tabs = renderRecordTabs({ label: "Open", tabs: [{ id: "", label: "Conversation" }, { id: "t", label: "Tests", current: true, close: { label: "Close Tests" } }] });
  assert.match(tabs, /role="tab" aria-selected="false" data-record-tab=""/u);
  assert.match(tabs, /aria-selected="true" data-record-tab="t"[^>]*>Tests<\/button><button type="button" class="mw-record-tab__close" aria-label="Close Tests"/u);
});

test("91-2T a plugin that declares the task-board feature gets the rules its board needs", () => {
  assert.deepEqual(sanitizePluginFrameStyleFeatures(["task-board"]), ["task-board"]);
  const sheet = pluginFrameServedStylesheet("feature-task-board")!;
  for (const name of [".mw-tasks", ".mw-task-line", ".mw-task-mark", ".mw-task-glance", ".mw-record-tabs", ".mw-record-path", ".mw-record-steps", ".mw-command-record"]) assert.ok(sheet.includes(name), name);
  assert.doesNotMatch(sheet, /#[0-9a-f]{3,8}\b/iu, "every colour is a token of the skin");
});
