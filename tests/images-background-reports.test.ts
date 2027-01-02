import { madeRecorder } from "./fixtures/round-made.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { InvalidateTarget } from "@molis-ai/molis-work-contracts/platform/refresh";
import { randomUUID } from "node:crypto";
import { aiReadingAuthority } from "@molis-ai/molis-work-service-knowledge";
import { ActionError, actionInputRevision, actionInputSubject, actionResultSubject, changedObjects, type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionView, type ArtifactContinueResult, type FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginFixVersionInput } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { createIsolatedPluginHarness, fakeActionClient } from "@molis-ai/molis-work-test-kit";
import { OVERVIEW_TABLE, type PluginStartContext, type PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import { installTextForTest, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readBackgroundTasks, runBackgroundTaskCommand } from "@molis-ai/molis-work-service-mainline";
import { createImagesActionHandlers, createImagesPlugin, imagesActions, imagesCollection, imagesCopy, imagesManifest, imagesRoutes, ENDED_SHOWN_MS, IMAGES_DATABASE, ImagesService, imagesBackgroundTasksOf, imagesOverviewRow } from "@molis-ai/molis-work-plugin-images";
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
    ["done", "done", "assistant", "已生成 2 张图片", [], []],
    ["failed", "failed", "assistant", "生成失败", [uiText.text("images.failure.no_image")], []],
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
    projectId: "p", database,
    imageGeneration: {} as never, background: {} as never,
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
  assert.deepEqual(notices, [{ topics: ["view:directory", "overview", "search", "mainline", "home"], subjects: [{ kind: "image_job", id: "blocked" }] }]);
});

test("Images: deleting a local copy refuses an edit committed after the snapshot, even without sync", async t => {
  const { service } = localGenerations(t);
  const control = { beforeEffect: async () => {} };
  const copy = await service.saveRecipe("copy", { prompt: "雨后", size: "", aspect_ratio: "" }, control);
  const changed = "雨后\r\n  灯光";
  await assert.rejects(service.deleteJob("p", copy.id, {
    async beforeEffect() { await service.editCopy(copy.id, changed, control); },
  }), { code: "images.request_conflict", text_key: "images.error.job-changed" });
  assert.equal(service.getJob("p", copy.id).prompt, changed);
  await service.deleteJob("p", copy.id, control);
  assert.deepEqual(service.listJobs("p"), []);
});

test("Images brings back a deleted job until its time is over or its place is taken", async t => {
  const { database, notices, service, add } = localGenerations(t);
  add("gone");
  const images = [{ id: "picture", filename: "picture.png", mime_type: "image/png", byte_length: 10 }];
  database.raw.prepare("UPDATE jobs SET status = 'succeeded', images_json = ?, finished_at = created_at WHERE id = ?").run(JSON.stringify(images), "gone");
  const control = { beforeEffect: async () => {} }, before = service.getJob("p", "gone");
  // The file writer of this fixture refuses every write: a deletion leaves the files where they are.
  const first = await service.deleteJob("p", "gone", control);
  assert.deepEqual(service.historyPage("p", {}), { items: [], next_cursor: null });
  await assert.rejects(service.deleteJob("p", "gone", control), { code: "images.not_found" });
  assert.deepEqual(await service.restoreJob("p", "gone", first.deleted_at, control), before);
  assert.deepEqual(service.getJob("p", "gone"), before);
  assert.deepEqual(notices, [{ topics: ["view:directory", "overview", "search", "mainline", "home"], subjects: [{ kind: "image_job", id: "gone" }] }]);
  await assert.rejects(service.restoreJob("p", "gone", first.deleted_at, control), { code: "images.request_conflict" });

  const second = await service.deleteJob("p", "gone", control);
  add("gone");
  await assert.rejects(service.restoreJob("p", "gone", second.deleted_at, control), { code: "images.request_conflict" });
  database.raw.exec("DELETE FROM jobs; UPDATE deleted_jobs SET deleted_at = 1");
  await service.recover(control);
  assert.deepEqual(database.all("SELECT id FROM deleted_jobs"), []);
});

test("An uncaptioned saved picture can cross spaces only with the picture and a valid identity mapping", () => {
  const context = { authorize() {}, spaceId: "source", project: () => ({ title: "Pictures" }), canUploadProject: () => true, hasArtifact: () => false };
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
  const record = { id: "copy", project_id: "p", status: "saved", prompt: "", model: "", api_format: "", connection_name: "",
    size: "", aspect_ratio: "", created_at: ago(10), finished_at: null, error: "" };
  const image = { id: "picture", mime_type: "image/png", byte_length: bytes.length, data_base64: bytes.toString("base64") };
  const value = { format: 1, spaceId: "source", project: { id: "p", title: "Pictures" }, record, images: [image] };
  const key = imagesCopy.key({ kind: imagesCopy.kind, projectId: "p", id: record.id });
  imagesCopy.validate({ key, value }, context);
  const next = imagesCopy.fork({ key, value }, {
    sourceSpaceId: "source", targetSpaceId: "target", sourceProjectId: "p", targetProjectId: "q", targetTitle: "Photos",
    id: (_kind, id) => "new-" + id, project: () => "q",
  });
  assert.deepEqual(next.value, { ...value, spaceId: "target", project: { id: "q", title: "Photos" },
    record: { ...record, id: "new-copy", project_id: "q" }, images: [{ ...image, id: "new-picture" }] });
  for (const changed of [
    { spaceId: "other" }, { images: [] }, { images: [image, image] }, { images: [{ ...image, mime_type: "image/jpeg" }] },
    { images: [{ ...image, byte_length: bytes.length + 1 }] }, { record: { ...record, prompt: " " } },
    { record: { ...record, model: "hidden" } }, { record: { ...record, aspect_ratio: "3:2" } },
    { record: { ...record, status: "succeeded", api_format: "openai-images", finished_at: ago(1) } },
  ]) assert.throws(() => imagesCopy.validate({ key, value: { ...value, ...changed } }, context), { code: "images.invalid" });
});

test("Saved images and prompts never schedule a generation, and only a committed copy enters history", async t => {
  t.after(installTextForTest({ locale: "en", packs: [packOf("plugins/native/images/locales/en.json")] }));
  const database = memoryPluginDatabase(IMAGES_DATABASE.schema), files = new Map<string, Uint8Array>();
  t.after(() => database.close());
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
  const uuid = randomUUID(), recipe = randomUUID(), restored = randomUUID(), published = randomUUID(), notices: InvalidateTarget[] = [];
  const refusedVersion = randomUUID();
  const reading = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const pinned: PluginFixVersionInput[] = [];
  let pause = false, fileWrites = 0;
  const context = { project_id: "p", requireGrant() {}, services: {
    database,
    imageGeneration: {}, background: {}, ui: { invalidate: (target: InvalidateTarget) => notices.push(target) },
    ownerFiles: { list: () => [], read: (name: string) => files.get(name),
      write: async (run: (writer: Partial<PluginOwnerFilesWriter>) => unknown) => run({
        writeFile(name, value, mode) { assert.equal(mode, "create"); assert.ok(!files.has(name)); files.set(name, value.slice()); fileWrites++; },
        removeTree(name) { files.delete(name); },
      }) },
    fixedVersions: {
      async fix(input: PluginFixVersionInput) { pinned.push(input); const version_uuid = randomUUID(); return { ref: { asset_uuid: version_uuid }, version: { version_uuid, ordinal: 1 }, created: true }; },
      get: (id: string) => id === uuid ? { version_uuid: uuid } : null,
      open(id: string) {
        assert.ok(id === uuid || id === published);
        return { info: { media_type: "image/png" }, bytes: async () => {
          if (pause) { reading.resolve(); await release.promise; }
          return bytes;
        } };
      },
      async readJson(id: string) { assert.equal(id, recipe); return { prompt: "雪山", size: "", aspect_ratio: "3:2", connection_id: "private-account" }; },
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
  } } as unknown as PluginStartContext;
  const plugin = createImagesPlugin(), id = imagesManifest.plugin_uuid;
  t.after(() => plugin.stop?.(context));
  const activate = async () => {
    const instance = await plugin.start(context), actions = new ActionService();
    actions.registerProvider({ provider: { provider_id: id, title: "Images", kind: "plugin", project_id: "p" },
      definitions: imagesManifest.actions!, handlers: instance!.actions! });
    return actions;
  };
  let service = await activate();
  const caller: ActionCallContext = { audience: "user", actor_id: "me", project_id: "p",
    principal: { kind: "human", entry: "workbench" }, permissions: ["images:read", "images:write", "images:files:write", "artifact:write", "images:delete"] };
  const harness = createIsolatedPluginHarness({ defaultCaller: caller, plugins: [{ id, actions: service.discover(caller),
    invoke: (ref, input, who) => service.invoke(who, ref, input) }] });
  const copy = (version_uuid: string, who = caller, inline = false, request_id = version_uuid === uuid ? "copy-picture" : "copy-recipe") => {
    const isPicture = version_uuid === uuid || version_uuid === published;
    const kind = imagesManifest.push!.kinds.find(k => k.kind === (isPicture ? "generated_image" : "image_job"))!;
    return harness.actions.invoke(who, { capability_id: kind.continue_action }, {
      request_id, artifact: { version_uuid, artifact_type_id: isPicture ? "images.picture" : "images.recipe", availability: "available",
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
  assert.equal(picture.prompt, "");
  const fallback = uiText.text("images.publication.picture");
  assert.equal(one.open.title, fallback);
  const directory = await call.invoke(imagesActions.directoryList, { limit: 5 });
  assert.deepEqual(directory.sections[0]?.rows.map(row => [row.id, row.title]), [[picture.id, fallback]]);
  const image = await call.invoke(imagesActions.image, { id: picture.id, image_id: picture.images[0]!.id });
  assert.deepEqual(Buffer.from(image.base64, "base64"), bytes);
  const sync = { actorId: "me", spaceId: "source", authorize() {}, project: () => ({ title: "Pictures" }), canUploadProject: () => true, hasArtifact: () => false };
  const collection = imagesCollection(context.services!.ownerFiles!, "p").create(database.raw, sync);
  const key = imagesCopy.key({ kind: imagesCopy.kind, projectId: "p", id: picture.id });
  const value = collection.read(key);
  assert.ok(value && typeof value === "object");
  assert.throws(() => imagesCopy.validate({ key, value: { ...value, images: [] } }, sync), { code: "images.invalid" });
  const copied = imagesCopy.fork({ key, value }, {
    sourceSpaceId: "source", targetSpaceId: "target", sourceProjectId: "p", targetProjectId: "q", targetTitle: "Photos",
    id: (_kind, id) => "new-" + id, project: () => "q",
  });
  assert.partialDeepStrictEqual(copied.value, {
    record: { id: "new-" + picture.id, project_id: "q", prompt: "", status: "saved", model: "", connection_name: "" },
    images: [{ id: "new-" + picture.images[0]!.id, data_base64: bytes.toString("base64") }],
  });
  const saved = await copy(recipe);
  const draft = (await call.invoke(imagesActions.get, { id: saved.open.id })).job;
  assert.deepEqual([draft.prompt, draft.aspect_ratio, draft.connection_id, draft.status, draft.images], ["雪山", "3:2", "", "saved", []]);
  const oldRecipe = await call.invoke(imagesActions.subject, { subject_id: draft.id });
  const oldPicture = await call.invoke(imagesActions.subject, { subject_id: picture.id });
  const edit = imagesActions.editCopy, input = { id: draft.id, prompt: "雪山日出" };
  const agent: ActionCallContext = { ...caller, audience: "agent", principal: { kind: "assistant" } };
  for (const kind of ["image_job", "generated_image"]) {
    const cards = { get: () => null, excluded: () => [{ kind, id: draft.id }], addReceipt() {} };
    const authority = aiReadingAuthority(cards, agent, edit, input)!;
    assert.throws(() => authority.assertCurrent(), { code: "knowledge.excluded" });
  }
  const edited = await harness.actions.invoke(agent, { capability_id: edit.capability_id }, input) as { update?: { previous: { prompt: string; revision: string } } };
  const { subject, revision } = await call.invoke(imagesActions.subject, { subject_id: draft.id });
  assert.deepEqual(actionInputSubject(edit.action, input), subject);
  assert.deepEqual(actionResultSubject(edit.action, input, edited), { subject, revision });
  assert.deepEqual(changedObjects(edit, input, edited), [{ subject, revision }]);
  const records = madeRecorder();
  const [made] = records.round([edit, input, edited]);
  assert.deepEqual([made?.subject, made?.revision, made?.change], [subject, revision, "updated"]);
  assert.equal(records.recorded(draft.id), revision);
  const same = await call.invoke(edit, input);
  assert.deepEqual(records.round([edit, input, same]), []);
  assert.equal(actionResultSubject(edit.action, input, same), null);
  assert.deepEqual(changedObjects(edit, input, same), []);
  const { previous } = edited.update!;
  assert.equal((await call.invoke(imagesActions.restore, { id: draft.id, previous })).job.prompt, "雪山");
  await assert.rejects(call.invoke(imagesActions.restore, { id: draft.id, previous }), { code: "images.request_conflict" });
  await call.invoke(edit, input);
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
  assert.equal(before.title, fallback + ".png");
  const caption = { id: picture.id, prompt: "封面" }, updated = await call.invoke(edit, caption);
  const current = await call.invoke(imagesActions.subject, { subject_id: picture.id });
  assert.deepEqual(actionResultSubject(edit.action, caption, updated), { subject: { kind: "image_job", id: picture.id }, revision: current.revision });
  const after = await currentFile();
  assert.equal(after.title, "封面.png");
  assert.notEqual(after.revision, before.revision);
  assert.equal(after.data, file.data);
  // A restart drops the action bindings. The request still identifies one version, even for two identical pictures.
  const writes = fileWrites;
  await plugin.stop?.(context);
  service = await activate();
  await assert.rejects(copy(published, caller, false, "copy-picture"), { code: "actions.conflict" });
  await assert.rejects(copy(recipe, caller, false, "copy-picture"), { code: "actions.conflict" });
  await assert.rejects(copy(uuid, caller, false, "copy-recipe"), { code: "actions.conflict" });
  assert.deepEqual((await copy(uuid)).open, { ...one.open, title: "封面" });
  assert.deepEqual((await copy(recipe)).open, { ...saved.open, title: "雪山日出" });
  assert.equal(fileWrites, writes);
  assert.equal(files.size, 1);
  assert.deepEqual(database.all("SELECT * FROM " + OVERVIEW_TABLE), []);
  assert.deepEqual(notices.map(n => n.subjects?.[0]?.id), [picture.id, draft.id, draft.id, draft.id, draft.id, picture.id], "the edit, its undo and the edit again each say so");
  // Another window saved both copies after this page opened its editor and deletion dialog.
  assert.ok(context.services);
  const routes = imagesRoutes({ ...context, actor_id: "me", services: { ...context.services, actions: {
    ...call, availability: () => assert.fail("Unexpected route discovery"), invokeQuery: () => assert.fail("Expected a command"),
  } } });
  const save = (read_revision: string) => routes.find(r => r.route_id === edit.capability_id)!.handle({
    method: "POST", pathname: "/jobs/" + draft.id + "/edit", actor_id: "me", params: { id: draft.id }, query: {},
    body: { prompt: "我的草稿\r\n🌄", read_revision },
  });
  const remove = (read_revision: string) => routes.find(r => r.route_id === imagesActions.delete.capability_id)!.handle({
    method: "DELETE", pathname: "/jobs/" + picture.id, actor_id: "me", params: { id: picture.id }, query: { read_revision }, body: null,
  });
  assert.equal(draft.revision, oldRecipe.revision);
  assert.equal(picture.revision, oldPicture.revision);
  assert.equal(actionInputRevision(edit.action, { id: draft.id, read_revision: draft.revision }, draft.id), oldRecipe.revision);
  assert.equal(actionInputRevision(imagesActions.delete.action, { id: picture.id, read_revision: picture.revision }, picture.id), oldPicture.revision);
  const staleEdit = await save(draft.revision), staleDelete = await remove(picture.revision);
  const stored = (await call.invoke(imagesActions.list, {})).items;
  assert.deepEqual([staleEdit.status, staleDelete.status, stored.find(j => j.id === draft.id)?.prompt,
    stored.find(j => j.id === picture.id)?.prompt, files.size, notices.length], [409, 409, "雪山日出", "封面", 1, 6]);
  assert.equal((staleEdit.body as { text_key: string }).text_key, "images.error.copy-changed");
  assert.equal((staleDelete.body as { text_key: string }).text_key, "images.error.job-changed");
  const latest = stored.find(j => j.id === draft.id)!;
  assert.equal(latest.revision, revision);
  const savedEdit = await save(latest.revision);
  assert.equal(savedEdit.status, 200);
  const changed = (savedEdit.body as { job: ImageJob }).job;
  assert.notEqual(changed.revision, revision);
  assert.equal(changed.revision, (await call.invoke(imagesActions.subject, { subject_id: draft.id })).revision);
  assert.equal((await save(latest.revision)).status, 200, "retrying the same edit makes no second change");
  assert.equal(notices.length, 7);
  assert.equal((await call.invoke(imagesActions.get, { id: draft.id })).job.prompt, "我的草稿\r\n🌄");
  assert.equal((await remove(current.revision)).status, 200);
  await assert.rejects(copy(uuid), { code: "images.not_found" });
  assert.equal(fileWrites, writes);
  assert.equal(files.size, 1, "Recently deleted keeps the image available for restore");
});

// P2-4 (WLN-39): restored from mainline-missed-runs.test.ts — Images background.tasks -> background.tasks.command stop & stale task refusal.
test("WLN-39 another plugin's long task: an image still generating is a row in the one shape, and its stop is Images' own cancel action run after asking Images again", async t => {
  const imagePluginId = builtinPluginUuid("images");
  const sampleJob = (id: string, status: ImageJob["status"]): ImageJob => ({
    id, project_id: "p1", request_id: `q-${id}`, connection_id: "c1", connection_name: "示例",
    api_format: "openai-images", model: "img-1", prompt: `一张图 ${id}`, size: "1024x1024",
    aspect_ratio: "1:1", status, images: [], error: "",
    created_at: "2026-11-14T02:00:00.000Z", finished_at: status === "running" ? null : "2026-11-14T02:01:00.000Z",
  });
  t.after(installTextForTest({ locale: "zh", packs: ["apps/workbench/resources/locales/zh.json", "plugins/native/images/locales/zh.json"].map(packOf) }));
  const caller: ActionExecutionContext = {
    actor_id: "person", audience: "user", principal: { kind: "human", entry: "workbench" },
    project_id: "p1", permissions: [], beforeEffect: async () => {},
  };
  let jobs = [sampleJob("j1", "running"), sampleJob("j2", "succeeded"), sampleJob("j3", "failed")];
  const asked: string[] = [];
  const handlers = createImagesActionHandlers({ service: () => ({ listJobs: (projectId: string) => { asked.push(projectId); return jobs; } }) } as never);
  const tasks = handlers.find(handler => handler.capability_id === imagesActions.backgroundTasks.capability_id)!;
  const view: ActionView = {
    ...imagesActions.backgroundTasks,
    provider: { provider_id: imagePluginId, title: "生图", kind: "plugin" },
    availability: { available: true },
  };
  const calls: Array<[capability: string, input: unknown, queryOnly: boolean]> = [];
  const client: ActionClient = fakeActionClient({
    discover: async () => [view],
    invoke: async (who, action, input) => {
      calls.push([action.capability_id, input, who.query_only === true]);
      return action.capability_id === imagesActions.backgroundTasks.capability_id
        ? tasks.handle(caller as never, input)
        : { job: sampleJob("j1", "cancelled") };
    },
  });

  const read = await readBackgroundTasks(caller, client);
  assert.deepEqual(
    [read.issues, read.tasks.map(row => [row.subject.kind, row.subject.id, row.state, row.waiting, row.title])],
    [[], [["image_job", "j1", "generating", false, "一张图 j1"]]],
    "only what is still running is a task",
  );
  assert.deepEqual(asked, ["p1"], "the caller's project");
  const row = read.tasks[0]!;
  assert.deepEqual(
    row.commands.map(command => [command.role, command.action, command.input]),
    [["stop", { capability_id: imagesActions.cancel.capability_id, provider_id: imagePluginId }, { id: "j1" }]],
  );
  assert.deepEqual([row.open?.kind, row.open?.surface, row.executor.kind], ["surface", imagePluginId, "plugin"]);

  assert.deepEqual(
    await runBackgroundTaskCommand(caller, client, { source: row.source, subject: row.subject, command: row.commands[0]! }),
    { role: "stop", output: { job: sampleJob("j1", "cancelled") } },
  );
  assert.deepEqual(calls.at(-1), [imagesActions.cancel.capability_id, { id: "j1" }, false]);
  const cancelCallsBefore = calls.filter(([capability]) => capability === imagesActions.cancel.capability_id).length;
  jobs = [sampleJob("j1", "cancelled")];
  await assert.rejects(
    runBackgroundTaskCommand(caller, client, { source: row.source, subject: row.subject, command: row.commands[0]! }),
    (error: unknown) => error instanceof ActionError && error.code === "mainline.task_changed",
    "already stopped: nothing left to stop",
  );
  assert.equal(calls.filter(([capability]) => capability === imagesActions.cancel.capability_id).length, cancelCallsBefore, "refused command must not invoke images.jobs.cancel again");
});
