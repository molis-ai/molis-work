import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { InvalidateTarget } from "@molis-ai/molis-work-contracts/platform/refresh";
import { randomUUID } from "node:crypto";
import { ActionError, type ActionCallContext, type ArtifactContinueResult, type FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginFixVersionInput } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { OVERVIEW_TABLE, type PluginStartContext, type PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import { installTextForTest, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import { FIXED_VERSIONS_SCHEMA_SQL, fixedVersionCopyReceiptRows } from "@molis-ai/molis-work-storage";
import { createImagesPlugin, imagesActions, imagesManifest, ENDED_SHOWN_MS, IMAGES_DATABASE, ImagesService, imagesBackgroundTasksOf, imagesOverviewRow } from "@molis-ai/molis-work-plugin-images";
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
    files: { rootPath: () => "", stat: () => null, read: () => null, open: () => null, list: () => [], async write() { throw new Error("image file cleanup failed"); } },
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

test("Saved images and prompts never schedule a generation, and only a committed copy enters history", async t => {
  const database = memoryPluginDatabase(IMAGES_DATABASE.schema), files = new Map<string, Uint8Array>();
  database.raw.exec(FIXED_VERSIONS_SCHEMA_SQL);
  const receiptRows = fixedVersionCopyReceiptRows(database.raw as never);
  t.after(() => database.close());
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
  const uuid = randomUUID(), recipe = randomUUID(), restored = randomUUID(), published = randomUUID(), notices: InvalidateTarget[] = [];
  const refusedVersion = randomUUID();
  const reading = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const pinned: PluginFixVersionInput[] = [];
  let pause = false, fileWrites = 0;
  const makeContext = () => ({ project_id: "p", requireGrant() {}, services: {
    database, personSettings: { onChange() {}, snapshot: () => ({ records: [], current: () => true }) },
    imageGeneration: {}, background: {}, ui: { invalidate: (target: InvalidateTarget) => notices.push(target) },
    ownerFiles: { list: () => [], read: (name: string) => files.get(name),
      write: async (run: (writer: Partial<PluginOwnerFilesWriter>) => unknown) => run({
        writeFile(name, value, mode) { assert.equal(mode, "create"); assert.ok(!files.has(name)); files.set(name, value.slice()); fileWrites++; },
        removeTree(name) { files.delete(name); },
      }) },
    fixedVersions: {
      async fix(input: PluginFixVersionInput) { pinned.push(input); return { ref: { asset_uuid: randomUUID() }, created: true }; },
      get: (id: string) => id === uuid ? { version_uuid: uuid } : null,
      open(id: string) {
        assert.ok(id === uuid || id === published);
        return { info: { media_type: "image/png" }, bytes: async () => {
          if (pause) { reading.resolve(); await release.promise; }
          return bytes;
        } };
      },
      async readJson(id: string) { assert.equal(id, recipe); return { prompt: "雪山", size: "", aspect_ratio: "3:2", connection_id: "private-account" }; },
      getCopyReceipt: (requestId: string) => receiptRows.get("p", requestId),
      async recordCopyReceipt(input: { readonly request_id: string; readonly version_uuid: string; readonly copy_id: string }) {
        const existing = receiptRows.get("p", input.request_id);
        if (existing) {
          if (existing.version_uuid !== input.version_uuid) {
            throw new ActionError("actions.conflict", "The copy request was already used for a different version", { text_key: "common.error.conflict" });
          }
          return existing;
        }
        const saved = { request_id: input.request_id, version_uuid: input.version_uuid, copy_id: input.copy_id, created_at: new Date().toISOString() };
        receiptRows.insert("p", saved);
        return saved;
      },
    },
    // A picture restored from a work-assets bundle: the 成果库 keeps its bytes, and Images reads them there.
    artifacts: {
      async content(reference: { version_uuid: string }) {
        if (reference.version_uuid === refusedVersion) throw new ActionError("actions.forbidden", "Image access was withdrawn", { text_key: "" });
        if (reference.version_uuid === published) return null;
        assert.equal(reference.version_uuid, restored);
        return new Uint8Array(bytes);
      },
    },
  } } as unknown as PluginStartContext);
  const context = makeContext();
  const plugin = createImagesPlugin(), instance = await plugin.start(context);
  t.after(() => plugin.stop?.(context));
  const service = new ActionService();
  const id = imagesManifest.plugin_uuid;
  service.registerProvider({ provider: { provider_id: id, title: "Images", kind: "plugin", project_id: "p" },
    definitions: imagesManifest.actions!, handlers: instance!.actions! });
  const caller: ActionCallContext = { audience: "user", actor_id: "me", project_id: "p",
    principal: { kind: "human", entry: "workbench" }, permissions: ["images:read", "images:write", "images:files:write", "artifact:write"] };
  const harness = createIsolatedPluginHarness({ defaultCaller: caller, plugins: [{ id, actions: service.discover(caller),
    invoke: (ref, input, who) => service.invoke(who, ref, input) }] });
  const copy = (version_uuid: string, who = caller, inline = false, request_id = version_uuid === uuid ? "copy-picture" : "copy-recipe") => {
    const kind = imagesManifest.push!.kinds.find(k => k.kind === (version_uuid === uuid ? "generated_image" : "image_job"))!;
    return harness.actions.invoke(who, { capability_id: kind.continue_action }, {
      request_id, artifact: { version_uuid, artifact_type_id: version_uuid === uuid ? "images.picture" : "images.recipe", availability: "available",
        ...(inline ? { content_kind: "inline", payload: { prompt: "forged", size: "", aspect_ratio: "" } } : { content_kind: "reference", content_ref: version_uuid }) },
    }) as Promise<ArtifactContinueResult>;
  };
  for (const version of [uuid, recipe]) await assert.rejects(copy(version, caller, true), { code: "actions.input_invalid" });
  await assert.rejects(copy(uuid, { ...caller, permissions: ["images:read", "images:write"] }), { code: "actions.forbidden" });
  let revoked = false;
  pause = true;
  const late = copy(uuid, { ...caller, assert_authority_current() { if (revoked) throw new ActionError("actions.forbidden", "revoked", { text_key: "" }); } });
  await reading.promise;
  revoked = true;
  release.resolve();
  pause = false;
  await assert.rejects(late, { code: "actions.forbidden" });
  assert.equal(fileWrites, 0);
  database.raw.exec("CREATE TRIGGER refuse BEFORE INSERT ON jobs BEGIN SELECT RAISE(ABORT, 'insert failed'); END");
  await assert.rejects(copy(uuid), { message: "insert failed" });
  assert.equal(fileWrites, 1, "the refused insert rolls back an already written file");
  assert.deepEqual([files.size, notices, database.all("SELECT id FROM jobs")], [0, [], []]);
  database.raw.exec("DROP TRIGGER refuse");
  const [one, two] = await Promise.all([copy(uuid), copy(uuid)]);
  assert.deepEqual(one, two);
  assert.equal(files.size, 1);
  const call = harness.boundActions;
  const picture = (await call.invoke(imagesActions.get, { id: one.open.id })).job;
  const image = await call.invoke(imagesActions.image, { id: picture.id, image_id: picture.images[0]!.id });
  assert.deepEqual(Buffer.from(image.base64, "base64"), bytes);
  const saved = await copy(recipe);
  const draft = (await call.invoke(imagesActions.get, { id: saved.open.id })).job;
  assert.deepEqual([draft.prompt, draft.aspect_ratio, draft.connection_id, draft.status, draft.images], ["雪山", "3:2", "", "saved", []]);
  await call.invoke(imagesActions.editCopy, { id: draft.id, prompt: "雪山日出" });
  assert.equal((await copy(recipe)).open.id, draft.id);
  assert.equal((await call.invoke(imagesActions.get, { id: draft.id })).job.prompt, "雪山日出");
  // Reusing a settled request_id for a different version (across picture/recipe kinds) must reject with 409 conflict.
  await assert.rejects(copy(recipe, caller, false, "copy-picture"), { code: "actions.conflict" });
  await assert.rejects(copy(uuid, caller, false, "copy-recipe"), { code: "actions.conflict" });
  assert.equal((await call.invoke(imagesActions.get, { id: draft.id })).job.prompt, "雪山日出");
  assert.deepEqual(Buffer.from((await call.invoke(imagesActions.image, { id: picture.id, image_id: picture.images[0]!.id })).base64, "base64"), bytes);
  const pin = async (kind: string, subject_id: string) => {
    const declaration = imagesManifest.push!.kinds.find(item => item.kind === kind)!;
    await harness.actions.invoke(caller, { capability_id: declaration.pin_action }, { subject_id });
    return pinned.at(-1)!;
  };
  assert.deepEqual((await pin("image_job", draft.id)).content, { json: { title: "Image job", prompt: "雪山日出", size: "", aspect_ratio: "3:2" } });
  assert.deepEqual((await pin("generated_image", picture.id)).content, { media_type: "image/png", bytes });
  const artifact = { version_uuid: uuid, version: 1, content_kind: "reference", content_ref: uuid, artifact_type_id: "images.picture", title: "image.png" };
  const file = await harness.actions.invoke(caller, { capability_id: "images.picture.preview" }, { artifact }) as FileContent;
  assert.deepEqual([file.media_type, Buffer.from(file.data, "base64")], ["image/png", bytes]);
  // Restored into the 成果库 as bytes, the picture has no content in its record and is not in Images' own store: Images reads it from the 成果库.
  const restoredArtifact = { version_uuid: restored, version: 1, content_kind: "reference", content_ref: randomUUID(), artifact_type_id: "images.picture", title: "image.png", payload: null };
  const restoredFile = await harness.actions.invoke(caller, { capability_id: "images.picture.preview" }, { artifact: restoredArtifact }) as FileContent;
  assert.deepEqual([restoredFile.media_type, Buffer.from(restoredFile.data, "base64")], ["image/png", bytes]);
  const reference = { ...artifact, version_uuid: published, content_ref: published };
  const shared = await harness.actions.invoke(caller, { capability_id: "images.picture.preview" }, { artifact: reference }) as FileContent;
  assert.deepEqual([shared.media_type, Buffer.from(shared.data, "base64")], ["image/png", bytes]);
  await assert.rejects(harness.actions.invoke(caller, { capability_id: "images.picture.preview" },
    { artifact: { ...artifact, version_uuid: refusedVersion, content_ref: refusedVersion } }), { code: "actions.forbidden" });
  const currentFile = () => call.invoke(imagesActions.fileContent, { subject: { kind: "generated_image", id: picture.id } });
  const before = await currentFile();
  assert.equal(before.title, "Generation record.png");
  await call.invoke(imagesActions.editCopy, { id: picture.id, prompt: "封面" });
  const after = await currentFile();
  assert.equal(after.title, "封面.png");
  assert.notEqual(after.revision, before.revision);
  assert.equal(after.data, file.data);
  assert.deepEqual(database.all("SELECT * FROM " + OVERVIEW_TABLE), []);
  assert.deepEqual(notices.map(n => n.subjects?.[0]?.id), [picture.id, draft.id, draft.id, picture.id]);

  // P1-7 restart boundary: stopping and re-starting Images over the same SQLite DB preserves 409 conflicts and replay across kinds.
  await plugin.stop?.(context);
  const restartedContext = makeContext();
  const restartedPlugin = createImagesPlugin(), restartedInstance = await restartedPlugin.start(restartedContext);
  t.after(() => restartedPlugin.stop?.(restartedContext));
  const restartedService = new ActionService();
  restartedService.registerProvider({ provider: { provider_id: id, title: "Images", kind: "plugin", project_id: "p" },
    definitions: imagesManifest.actions!, handlers: restartedInstance!.actions! });
  const restartedHarness = createIsolatedPluginHarness({ defaultCaller: caller, plugins: [{ id, actions: restartedService.discover(caller),
    invoke: (ref, input, who) => restartedService.invoke(who, ref, input) }] });
  const copyAfterRestart = (version_uuid: string, request_id: string) => {
    const kind = imagesManifest.push!.kinds.find(k => k.kind === (version_uuid === uuid ? "generated_image" : "image_job"))!;
    return restartedHarness.actions.invoke(caller, { capability_id: kind.continue_action }, {
      request_id, artifact: { version_uuid, artifact_type_id: version_uuid === uuid ? "images.picture" : "images.recipe", availability: "available",
        content_kind: "reference", content_ref: version_uuid },
    }) as Promise<ArtifactContinueResult>;
  };
  const conflict409 = (error: unknown) => {
    assert.equal((error as { code?: string }).code, "actions.conflict");
    assert.equal((error as { text_key?: string }).text_key, "common.error.conflict");
    assert.equal(actionHttpStatus(error), 409);
    return true;
  };
  await assert.rejects(copyAfterRestart(recipe, "copy-picture"), conflict409);
  await assert.rejects(copyAfterRestart(uuid, "copy-recipe"), conflict409);
  assert.equal((await copyAfterRestart(recipe, "copy-recipe")).open.id, draft.id);
  assert.equal((await copyAfterRestart(uuid, "copy-picture")).open.id, picture.id);
  const persistedReceipts = database.raw.prepare(
    "SELECT project_id, request_id, version_uuid, copy_id FROM molis_fixed_version_copy_receipts ORDER BY request_id",
  ).all().map(row => ({ ...row }));
  assert.deepEqual(persistedReceipts, [
    { project_id: "p", request_id: "copy-picture", version_uuid: uuid, copy_id: picture.id },
    { project_id: "p", request_id: "copy-recipe", version_uuid: recipe, copy_id: draft.id },
  ]);
});
