import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { InvalidateTarget } from "@molis-ai/molis-work-contracts/platform/refresh";
import { OVERVIEW_TABLE } from "@molis-ai/molis-work-contracts/platform/plugin";
import { installTextForTest, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ENDED_SHOWN_MS, IMAGES_DATABASE, ImagesService, imagesBackgroundTasksOf, imagesOverviewRow } from "@molis-ai/molis-work-plugin-images";
import { IMAGE_JOB_FAILURES, type ImageJob } from "@molis-ai/molis-work-plugin-images/contract";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { shippedPack } from "./fixtures/shipped-language-file.js";

const packOf = (file: string) => shippedPack(file);
const NOW = Date.parse("2026-11-15T10:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const job = (id: string, status: ImageJob["status"], finished: number | null, more: Partial<ImageJob> = {}): ImageJob => ({ id, project_id: "p", request_id: `r-${id}`, connection_id: "c", connection_name: "厂商",
  api_format: "openai-images", model: "m1", prompt: `画 ${id}`, size: "1024x1024", aspect_ratio: "1:1", status, images: [], error: "", created_at: ago(30 * 60_000),
  finished_at: finished === null ? null : ago(finished), ...more });

// PWA-155: a generation runs on its own once started, so Images' rows report to the Assistant; one that ended stays a short while
// in an ended state so the Assistant can tell the person once, and one the person stopped is not news.
test("PWA-155 Images' tasks report to the Assistant: a running generation, and one that ended in the last ten minutes, done or failed", t => {
  t.after(installTextForTest({ locale: "zh", packs: [packOf("plugins/native/images/locales/zh.json")] }));
  const { tasks } = imagesBackgroundTasksOf([
    job("running", "running", null),
    job("done", "succeeded", 60_000, { images: [{} as never, {} as never] }),
    job("failed", "failed", 5 * 60_000, { error: "no_image" }),
    job("stale", "succeeded", ENDED_SHOWN_MS + 1),
    job("stopped", "cancelled", 60_000),
  ], NOW);
  assert.deepEqual(tasks.map(task => [task.subject.id, task.state, task.reports_to, task.step?.text, task.details.map(line => line.text), task.commands.map(command => command.role)]), [
    ["running", "generating", "assistant", "正在用 m1 生成", [], ["stop"]],
    ["done", "done", "assistant", "生成好了 2 张", [], []],
    ["failed", "failed", "assistant", "没有生成出来", [uiText.text("images.failure.no_image")], []],
  ]);
  assert.equal(tasks[1]!.updated_at, ago(60_000), "an ended row is dated by when it ended: its report key is that end");
  // Decision 91: the row's title is the person's whole prompt; the panel shortens it in display.
  const prompt = "第一行 🟢\n" + "长".repeat(2000);
  assert.equal(imagesBackgroundTasksOf([job("long", "running", null, { prompt })], NOW).tasks[0]!.title, prompt);
});

// BL-b32 ①: a failed job stores a reason code, and the reader's language puts it into words: an English reader sees no stored Chinese.
test("Images' failed rows read the stored reason in the reader's language", t => {
  t.after(installTextForTest({ locale: "en", packs: [packOf("plugins/native/images/locales/en.json")] }));
  const { tasks } = imagesBackgroundTasksOf(IMAGE_JOB_FAILURES.map(reason => job(reason, "failed", 60_000, { error: reason })), NOW);
  assert.equal(tasks.length, IMAGE_JOB_FAILURES.length);
  for (const task of tasks) {
    const [line] = task.details.map(detail => detail.text);
    assert.ok(line && line !== `images.failure.${task.subject.id}`, `${task.subject.id} has words in English`);
    assert.doesNotMatch(line, /[\u3040-\u30ff\u3400-\u9fff]/u, `${task.subject.id} carries no CJK for an English reader`);
  }
});

// UPP-37 (V17): the same rule as the overview row Images writes with the job, in neutral fields only: no step words, no commands.
test("UPP-37 Images' overview rows: a running generation and one ended in the last ten minutes, reporting to the Assistant", () => {
  const rows = [job("running", "running", null), job("done", "succeeded", 60_000), job("failed", "interrupted", 5 * 60_000), job("stale", "succeeded", ENDED_SHOWN_MS + 1),
    job("stopped", "cancelled", 60_000)].map(item => imagesOverviewRow(item, NOW));
  assert.deepEqual(rows.map(row => row && [row.row_id, row.state, row.waiting, row.reports_to, row.title, row.open]), [
    ["running", "generating", false, "assistant", "画 running", { surface: builtinPluginUuid("images"), id: "running" }],
    ["done", "done", false, "assistant", "画 done", { surface: builtinPluginUuid("images"), id: "done" }],
    ["failed", "failed", false, "assistant", "画 failed", { surface: builtinPluginUuid("images"), id: "failed" }],
    null, null,
  ]);
  assert.equal(rows[1]!.updated_at, ago(60_000));
});

function localGenerations(t: TestContext) {
  const database = memoryPluginDatabase(IMAGES_DATABASE.schema);
  t.after(() => database.close());
  const notices: InvalidateTarget[] = [];
  const service = new ImagesService({
    projectId: "p", installationGeneration: "images-test-generation", database,
    connections: {} as never, imageGeneration: {} as never, background: {} as never,
    files: { rootPath: () => "", stat: () => null, read: () => null, list: () => [], async write() { throw new Error("image file cleanup failed"); } },
    ui: { invalidate(target) { if (target) notices.push(target); } },
  });
  const insert = database.raw.prepare(`INSERT INTO jobs
    (id, request_id, input_hash, connection_id, connection_name, api_format, model, prompt, size, aspect_ratio, status, images_json, error, created_at, finished_at)
    VALUES (?, ?, 'hash', 'c', 'fixture', 'openai-images', 'm1', ?, '', '', 'running', '[]', '', ?, NULL)`);
  const add = (id: string, created = new Date().toISOString()) => insert.run(id, `req-${id}`, `draw ${id}`, created);
  return { database, notices, service, add };
}

test("SLIM-20 AP-14 S03 Images recovery keeps every reportable generation in the overview", async t => {
  const { database, service, add } = localGenerations(t);
  const ids = Array.from({ length: 501 }, (_, i) => `job-${i}`);
  for (const id of ids) add(id);
  await service.recover({ beforeEffect: async () => {} });
  const rows = database.raw.prepare(`SELECT row_id FROM ${OVERVIEW_TABLE} WHERE kind = 'background_task' AND state = 'failed'`).all();
  assert.deepEqual(new Set(rows.map(row => row.row_id)), new Set(ids));
});

test("S11 Images history cursor survives tied timestamps, a deleted boundary and a newer generation", t => {
  const { database, service, add } = localGenerations(t);
  const tied = new Date(NOW).toISOString();
  add("c", tied); add("a", tied); add("b", tied); add("old", ago(1000));
  const first = service.historyPage("p", { cursor: null, page_size: 2 });
  assert.deepEqual(first.items.map(item => item.id), ["c", "b"]);
  assert.ok(first.next_cursor);
  database.raw.prepare("DELETE FROM jobs WHERE id = ?").run("b");
  add("new", new Date(NOW + 1000).toISOString());
  const next = service.historyPage("p", { cursor: first.next_cursor, page_size: 2 });
  assert.deepEqual(next.items.map(item => item.id), ["a", "old"]);
  assert.equal(next.next_cursor, null);
  assert.deepEqual(service.historyPage("p", {}).items.map(item => item.id), ["new", "c", "a", "old"]);
  assert.throws(() => service.historyPage("p", { cursor: "bad cursor" }), { code: "images.invalid" });
});

test("S12 Images publishes the changed job subjects only after recovery commits", async t => {
  const { database, notices, service, add } = localGenerations(t);
  add("blocked");
  database.raw.exec(`CREATE TRIGGER refuse_report BEFORE INSERT ON ${OVERVIEW_TABLE}
    BEGIN SELECT RAISE(ABORT, 'refused report'); END`);
  const control = { beforeEffect: async () => {} };
  await assert.rejects(service.recover(control), { code: "ERR_SQLITE_ERROR", errcode: 1811 });
  assert.equal(service.getJob("p", "blocked").status, "running");
  assert.deepEqual(notices, []);
  database.raw.exec("DROP TRIGGER refuse_report");
  await service.recover(control);
  await service.recover(control);
  assert.equal(service.getJob("p", "blocked").status, "interrupted");
  assert.deepEqual(notices, [{ topics: ["view:directory", "overview", "search", "mainline"], subjects: [{ kind: "image_job", id: "blocked" }] }]);
});

test("S12 Images reports a committed deletion even if removing its image file fails afterwards", async t => {
  const { database, notices, service, add } = localGenerations(t);
  add("gone");
  const images = [{ id: "picture", filename: "picture.png", mime_type: "image/png", byte_length: 10 }];
  database.raw.prepare("UPDATE jobs SET status = 'succeeded', images_json = ?, finished_at = created_at WHERE id = ?").run(JSON.stringify(images), "gone");
  const control = { beforeEffect: async () => {} };
  await assert.rejects(service.deleteJob("p", "gone", control), { message: "image file cleanup failed" });
  assert.deepEqual(service.historyPage("p", {}), { items: [], next_cursor: null });
  await assert.rejects(service.deleteJob("p", "gone", control), { code: "images.not_found" });
  assert.deepEqual(notices, [{ topics: ["view:directory", "overview", "search", "mainline"], subjects: [{ kind: "image_job", id: "gone" }] }]);
});
