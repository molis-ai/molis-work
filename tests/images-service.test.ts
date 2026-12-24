import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ServerResponse } from "node:http";
import test from "node:test";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { ImagesConnections, ImagesService, imagesActions as actions, imagesManifest, IMAGES_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-images";
import { imageRuntimeFixture, imageTerminal, imageUntil, imageReply, IMAGE_PNG } from "./fixtures/images-runtime.js";
import { pagePack } from "./fixtures/page-text.js";

// W5-01-IMGPORT-02: one real Home supervisor, real action authority, real provider HTTP and persistent bytes.
test("Images Runtime persists bytes, isolates projects and deduplicates concurrent requests", async t => {
  const f = await imageRuntimeFixture(t), client = f.client(), { connection } = await f.connection();
  const input = { request_id: "same-click", connection_id: connection.id, prompt: "纸雕狐狸" };
  const [first, repeated] = await Promise.all([client.invoke(actions.start, input), client.invoke(actions.start, input)]);
  assert.equal(first.job.id, repeated.job.id);
  await assert.rejects(client.invoke(actions.start, { ...input, prompt: "不同内容" }), { code: "images.request_conflict", text_key: "images.error.generation-conflict" });
  const job = await imageTerminal(client, first.job.id); assert.equal(job.status, "succeeded"); assert.equal(f.calls.length, 1);
  assert.equal((await client.invoke(actions.start, input)).job.id, job.id); assert.equal(f.calls.length, 1);
  const image = await client.invoke(actions.image, { id: job.id, image_id: job.images[0]!.id });
  assert.equal(image.base64, IMAGE_PNG); assert.equal(image.mime_type, "image/png");
  assert.deepEqual(await f.client("project-b").invoke(actions.list, {}), { items: [], next_cursor: null });
  await assert.rejects(f.client("project-b").invoke(actions.image, { id: job.id, image_id: job.images[0]!.id }), { code: "images.not_found" });
  await client.invoke(actions.deleteConnection, { id: connection.id });
  assert.equal((await client.invoke(actions.get, { id: job.id })).job.status, "succeeded");
  await client.invoke(actions.delete, { id: job.id });
  assert.deepEqual(f.assets(), []);
});

test("W5-01-IMGPORT-02: two-job Home limit, cancellation and ignored late replies", async t => {
  const replies = new Map<string, () => void>();
  const f = await imageRuntimeFixture(t, { respond: (input, response) => { replies.set(String(input.prompt), () => imageReply(response)); } });
  // Each partition's Images counts the generations in its own library (batch 108), so the cap is reached within one partition.
  const { connection } = await f.connection(), one = f.client(), two = f.client("project-a");
  const input = (id: string) => ({ request_id: id, connection_id: connection.id, prompt: id });
  const a = await one.invoke(actions.start, input("one")), b = await two.invoke(actions.start, input("two"));
  await assert.rejects(one.invoke(actions.start, input("three")), { code: "images.busy", text_key: "images.error.busy", text_args: { count: 2 } });
  await imageUntil(() => replies.size === 2);
  assert.equal((await one.invoke(actions.cancel, { id: a.job.id })).job.status, "cancelled");
  const c = await one.invoke(actions.start, input("three")); await imageUntil(() => replies.size === 3);
  for (const reply of replies.values()) reply();
  assert.equal((await imageTerminal(two, b.job.id)).status, "succeeded"); assert.equal((await imageTerminal(one, c.job.id)).status, "succeeded");
  assert.equal((await one.invoke(actions.get, { id: a.job.id })).job.status, "cancelled");
  assert.equal(f.assets().length, 2);
});

test("W5-01-IMGPORT-02 RAC-329: stop writes no failure; restart interrupts once and reclaims only unreferenced files (the recovery is Images' own, outside any action)", async t => {
  const f = await imageRuntimeFixture(t, { respond: (input, response) => { if (input.prompt === "saved") imageReply(response); } }), client = f.client(), { connection } = await f.connection();
  const saved = await client.invoke(actions.start, { request_id: "saved", connection_id: connection.id, prompt: "saved" });
  const savedJob = await imageTerminal(client, saved.job.id);
  assert.equal(savedJob.status, "succeeded");
  const input = { request_id: "restart", connection_id: connection.id, prompt: "保留原文" };
  const { job } = await client.invoke(actions.start, input); await imageUntil(() => f.calls.length === 2);
  const install = f.supervisor.installation(imagesManifest.plugin_uuid)!;
  await f.platform.runtime.stop(install.install_id);
  const db = new DatabaseSync(f.library(), { readOnly: true });
  try { assert.equal(db.prepare("SELECT status FROM jobs WHERE id=?").get(job.id)!.status, "running"); } finally { db.close(); }
  const orphan = join(f.assetsDirectory(), "orphan.png"); writeFileSync(orphan, "partial generated bytes");
  await f.platform.supervisor.restart(imagesManifest.plugin_uuid);
  const recovered = (await client.invoke(actions.get, { id: job.id })).job;
  assert.equal(recovered.status, "interrupted"); assert.equal(recovered.prompt, input.prompt);
  // B2R-05 / UPP-32. A retried delivery returns the same subject and interruption for the Assistant to show later.
  const deadline = { source: "plugin" as const, entry_key: `job:${job.id}`, due_at: new Date().toISOString(), late: true };
  for (let delivery = 0; delivery < 2; delivery++) {
    assert.deepEqual(await f.platform.deliverDue(imagesManifest.plugin_uuid, deadline), {
      reminder: { channel_id: "unfinished", title: input.prompt, interrupted: true, open: { surface: builtinPluginUuid("images"), id: job.id } },
    });
  }
  assert.equal((await client.invoke(actions.start, input)).job.id, job.id); assert.equal(f.calls.length, 2);
  assert.deepEqual(f.assets(), [savedJob.images[0]!.filename]);
  assert.equal((await client.invoke(actions.image, { id: savedJob.id, image_id: savedJob.images[0]!.id })).base64, IMAGE_PNG);
});

// PG-017 P2c: clearing unreferenced files at start is tidying that can wait. An installation the person switched `images:read` off for must
// still start (its routes are refused by their own gate, S-15), keep the files, and the next start that holds it again clears them.
test("PG-017 P2c: a start without images:read still runs, leaves unreferenced files alone and the next start with it reclaims them", async t => {
  const f = await imageRuntimeFixture(t), install = f.supervisor.installation(imagesManifest.plugin_uuid)!;
  await f.platform.runtime.stop(install.install_id);
  const assets = f.assetsDirectory(), orphan = join(assets, "orphan.png");
  mkdirSync(assets, { recursive: true }); writeFileSync(orphan, "partial generated bytes");
  await f.setService("images:read", false);
  assert.equal((await f.platform.supervisor.restart(imagesManifest.plugin_uuid)).status, "running");
  assert.equal(existsSync(orphan), true, "nothing was cleared without the grant to read the files");
  await f.platform.runtime.stop(install.install_id);
  await f.setService("images:read", true);
  assert.equal((await f.platform.supervisor.restart(imagesManifest.plugin_uuid)).status, "running");
  assert.equal(existsSync(orphan), false, "the next start with the grant reclaimed it");
});

for (const invalidation of ["caller", "install", "delete-project", "cancel", "disable-and-enable"] as const) {
  test(`W5-01-IMGPORT-02 W5-01-IMGPORT-03: ${invalidation} refuses late success and failure records`, async t => {
    const requested = Promise.withResolvers<ServerResponse>(), completed = Promise.withResolvers<void>();
    let allowed = true;
    const f = await imageRuntimeFixture(t, { respond: (_input, response) => requested.resolve(response), context: context => {
      const background = context.services!.background!;
      return { ...context, services: { ...context.services!, background: { ...background,
        start: (work, options) => background.start(async control => { try { return await work(control); } finally { completed.resolve(); } }, options),
      } } };
    } });
    const client = f.client("project-a", { assert_authority_current: () => { if (!allowed) throw new Error("caller revoked"); } });
    const { connection, account } = await f.connection(), { job } = await client.invoke(actions.start, { request_id: "late", connection_id: connection.id, prompt: "固定原文" });
    const response = await requested.promise;
    withConnectorConnections(f.home, store => store.rename(account, "改过名字的账号"));
    if (invalidation === "caller") allowed = false;
    if (invalidation === "install") f.platform.supervisor.revoke(imagesManifest.plugin_uuid);
    if (invalidation === "delete-project") assert.equal(await f.clearProject("project-a"), true);
    const cancelled = invalidation === "cancel" ? (await client.invoke(actions.cancel, { id: job.id })).job : undefined;
    if (cancelled) assert.equal(cancelled.status, "cancelled");
    if (invalidation === "disable-and-enable") withConnectorConnections(f.home, store => {
      store.setEnabled(account, false);
      store.setEnabled(account, true);
    });
    imageReply(response);
    await completed.promise;
    // Deleting the project deletes its partition's library (batch 108): nothing of the job is left to write to.
    if (invalidation === "delete-project") assert.equal(existsSync(f.library()), false);
    else {
      const db = new DatabaseSync(f.library(), { readOnly: true });
      try {
        assert.deepEqual({ ...db.prepare("SELECT status,images_json,error,finished_at FROM jobs WHERE id=?").get(job.id) },
          { status: cancelled ? "cancelled" : "running", images_json: "[]", error: cancelled?.error ?? "", finished_at: cancelled?.finished_at ?? null });
      }
      finally { db.close(); }
    }
    assert.deepEqual(f.assets(), []);
    assert.equal(f.calls.length, 1);
  });
}

test("B2 I1: changing the service's model while a sent request waits keeps the returned images", async t => {
  let reply: (() => void) | undefined;
  const f = await imageRuntimeFixture(t, { respond: (_input, response) => { reply = () => imageReply(response); } });
  const client = f.client("project-a");
  const { connection } = await f.connection(), { job } = await client.invoke(actions.start, { request_id: "kept", connection_id: connection.id, prompt: "固定原文" });
  await imageUntil(() => !!reply);
  await f.client(null).invoke(actions.saveConnection, { ...f.input, id: connection.id, model: "changed" });
  reply!();
  const done = await imageTerminal(client, job.id);
  assert.equal(done.status, "succeeded"); assert.equal(f.assets().length, 1);
});

const BEFORE_SEND = { base_url: "whose address changes", model: "whose model changes", api_format: "whose protocol changes", delete: "that is deleted" } as const;
for (const change of ["base_url", "model", "api_format", "delete"] as const) {
  test(`B2 I1: a service ${BEFORE_SEND[change]} after start but before the vendor is asked stops the job and asks nothing`, async t => {
    // The run is held after the job is recorded and before it asks the vendor; the person changes the service in between.
    const held = Promise.withResolvers<void>();
    const f = await imageRuntimeFixture(t, { context: context => {
      const background = context.services!.background!;
      return { ...context, services: { ...context.services!, background: { ...background, start: (run, options) => background.start(async task => { await held.promise; return run(task); }, options) } } };
    } });
    const client = f.client(), { connection } = await f.connection();
    const { job } = await client.invoke(actions.start, { request_id: `changed-${change}`, connection_id: connection.id, prompt: "还没发出" });
    const edit = { base_url: { base_url: f.input.base_url.replace(/\/v1$/u, "/v2") }, model: { model: "another-model" }, api_format: { api_format: "gemini-images" as const } };
    if (change === "delete") await f.client(null).invoke(actions.deleteConnection, { id: connection.id });
    else await f.client(null).invoke(actions.saveConnection, { ...f.input, id: connection.id, ...edit[change] });
    held.resolve();
    const done = await imageTerminal(client, job.id);
    assert.equal(f.calls.length, 0, "the vendor was never asked");
    assert.notEqual(done.status, "succeeded");
    assert.deepEqual(done.images, []); assert.equal(f.assets().length, 0);
  });
}

test("W5-01-IMGPORT-02: provider errors are redacted and a failed request never retries", async t => {
  const f = await imageRuntimeFixture(t, { respond: (_input, response) => { response.writeHead(500); response.end("sensitive-provider-response"); } });
  const { connection } = await f.connection(), client = f.client(), input = { request_id: "failed", connection_id: connection.id, prompt: "原文" };
  const { job } = await client.invoke(actions.start, input), failed = await imageTerminal(client, job.id);
  assert.equal(failed.status, "failed"); assert.doesNotMatch(failed.error, /sensitive-provider-response/);
  assert.equal((await client.invoke(actions.start, input)).job.id, job.id); assert.equal(f.calls.length, 1);
});

test("W5-01-IMGPORT-03: project deletion cancels admission before any job or provider request, and the same project id can start fresh", async t => {
  let pause = false;
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const f = await imageRuntimeFixture(t, { context: context => {
    const database = context.services!.database!;
    return { ...context, services: { ...context.services!, database: { ...database, async transaction(write, options) {
      if (pause) { pause = false; entered.resolve(); await release.promise; }
      return database.transaction(write, options);
    } } } };
  } });
  const { connection } = await f.connection(), input = { request_id: "admitting", connection_id: connection.id, prompt: "固定项目" };
  pause = true;
  const pending = f.client().invoke(actions.start, input), refused = assert.rejects(pending, { code: "actions.plugin_unavailable" });
  await entered.promise;
  assert.equal(await f.clearProject("project-a"), true);
  release.resolve(); await refused;
  assert.deepEqual(await f.client().invoke(actions.list, {}), { items: [], next_cursor: null }); assert.equal(f.calls.length, 0);
  const next = await f.client().invoke(actions.start, input);
  assert.equal((await imageTerminal(f.client(), next.job.id)).status, "succeeded"); assert.equal(f.calls.length, 1);
});

for (const position of ["before-create", "after-create"] as const) {
  test(`W5-01-IMGPORT-03: project deletion ${position} cannot restore its job or commit late images`, async t => {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let pause = true;
    const f = await imageRuntimeFixture(t, { context: context => {
      const files = context.services!.ownerFiles!;
      return { ...context, services: { ...context.services!, ownerFiles: { ...files, async write(run) {
        if (!pause) return files.write(run);
        pause = false;
        const atDeletion = () => { entered.resolve(); return release.promise; };
        if (position === "before-create") await atDeletion();
        const result = await files.write(run);
        if (position === "after-create") await atDeletion();
        return result;
      } } } };
    } });
    const { connection } = await f.connection();
    await f.client().invoke(actions.start, { request_id: position, connection_id: connection.id, prompt: "删除交错" });
    await entered.promise; assert.equal(await f.clearProject("project-a"), true); release.resolve();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(await f.client().invoke(actions.list, {}), { items: [], next_cursor: null });
    // Deleting the project takes its partition's files with it (batch 108), a picture written before the deletion included.
    assert.equal(f.assets().length, 0);
    await f.platform.supervisor.restart(imagesManifest.plugin_uuid);
    assert.deepEqual(f.assets(), []);
    assert.deepEqual(await f.client().invoke(actions.list, {}), { items: [], next_cursor: null });
  });
}

test("W5-01-IMGPORT-02 D8: image generation has no 180s wall-clock cutoff and keeps paid images arriving after 200s without retrying", async t => {
  const response = Promise.withResolvers<ServerResponse>();
  const f = await imageRuntimeFixture(t, { respond: (_input, res) => { response.resolve(res); } }), { connection } = await f.connection();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const client = f.client(), input = { request_id: "slow-image", connection_id: connection.id, prompt: "一次等待" };
  const { job } = await client.invoke(actions.start, input);
  const res = await response.promise;
  // Advance past the former 180s IMAGE_TIMEOUT_MS — job remains running and is not killed by a Host wall clock.
  t.mock.timers.tick(200_000); t.mock.timers.reset();
  assert.equal((await client.invoke(actions.get, { id: job.id })).job.status, "running");
  imageReply(res);
  const result = await imageTerminal(client, job.id);
  assert.equal(result.status, "succeeded"); assert.equal(result.images.length, 1);
  assert.equal((await client.invoke(actions.start, input)).job.id, job.id); assert.equal(f.calls.length, 1);
});


test("RAC-329 a caller without images:files:write can read and list but can neither start a generation nor delete one: no provider request, no job, no file", async t => {
  const f = await imageRuntimeFixture(t);
  const { connection } = await f.connection();
  const withoutFiles = IMAGES_ACTION_PERMISSIONS.filter(permission => permission !== "images:files:write");
  assert.ok(withoutFiles.includes("images:generate") && withoutFiles.includes("images:delete") && withoutFiles.includes("images:read"));
  const limited = f.client("project-a", { permissions: withoutFiles });
  await assert.rejects(limited.invoke(actions.start, { request_id: "no-files", connection_id: connection.id, prompt: "没有文件权限" }), { code: "actions.forbidden" });
  assert.deepEqual(await limited.invoke(actions.list, {}), { items: [], next_cursor: null }); assert.equal(f.calls.length, 0); assert.deepEqual(f.assets(), []);
  const started = await f.client().invoke(actions.start, { request_id: "with-files", connection_id: connection.id, prompt: "有文件权限" });
  const done = await imageTerminal(f.client(), started.job.id);
  assert.equal(done.status, "succeeded"); assert.equal(f.assets().length, 1);
  assert.equal((await limited.invoke(actions.get, { id: done.id })).job.id, done.id);
  assert.equal((await limited.invoke(actions.image, { id: done.id, image_id: done.images[0]!.id })).filename, done.images[0]!.filename, "reading is images:read");
  await assert.rejects(limited.invoke(actions.delete, { id: done.id }), { code: "actions.forbidden" });
  assert.equal(f.assets().length, 1, "the file is still there");
});

// T-212 (MISC 「T-208 起草」): the checks Images makes itself count characters, the unit the action schemas' maxLength counts, not UTF-16 units.
// WIDE (U+1F7E2) is one character and two units. Only ids carry an edge (request id 128); what the person writes has none (decision 91).
const WIDE = "\u{1F7E2}";

for (const count of [16_001, 40_000]) {
  test(`RAC-2115 a prompt of ${count} two-unit characters (${count * 2} units) over several lines is started, kept whole and sent to the provider`, async t => {
    const f = await imageRuntimeFixture(t), client = f.client(), { connection } = await f.connection();
    const prompt = "第一行\n" + WIDE.repeat(count) + "\n  缩进的最后一行";
    const { job } = await client.invoke(actions.start, { request_id: `wide-prompt-${count}`, connection_id: connection.id, prompt });
    assert.ok(job.prompt === prompt, "the job keeps the whole prompt");
    const done = await imageTerminal(client, job.id);
    assert.equal(done.status, "succeeded", done.error);
    assert.ok(done.prompt === prompt, "the stored job keeps the whole prompt");
    assert.equal(f.calls.length, 1, "the provider was called once");
  });
}

test("RAC-2116 a request id of 128 two-unit characters is accepted and still deduplicates the same submission", async t => {
  const f = await imageRuntimeFixture(t), client = f.client(), { connection } = await f.connection();
  const input = { request_id: WIDE.repeat(128), connection_id: connection.id, prompt: "长请求号" };
  const { job } = await client.invoke(actions.start, input);
  assert.ok(job.request_id === input.request_id, "the job keeps the whole request id");
  assert.equal((await imageTerminal(client, job.id)).status, "succeeded");
  assert.equal((await client.invoke(actions.start, input)).job.id, job.id);
  assert.equal(f.calls.length, 1, "the same submission did not call the provider again");
});

test("RAC-2117 decision 91: a size and a service name the person writes are taken whole, however long", async t => {
  const f = await imageRuntimeFixture(t), client = f.client(), { connection } = await f.connection();
  const { job } = await client.invoke(actions.start, { request_id: "size-long", connection_id: connection.id, prompt: "尺寸", size: WIDE.repeat(500) });
  assert.ok(job.size === WIDE.repeat(500), "the job keeps the whole size");
  await imageTerminal(client, job.id); // Only admission is under test here; what the vendor does with such a size is not.
  const named = await f.client(null).invoke(actions.saveConnection, { ...f.input, name: WIDE.repeat(1000) });
  assert.ok(named.connection.name === WIDE.repeat(1000), "the saved service keeps the whole name");
});

test("RAC-2118 ordinary text keeps its edges: padding is trimmed, an empty size means none, a blank one is refused", async t => {
  const f = await imageRuntimeFixture(t), client = f.client(), { connection } = await f.connection();
  const start = (request_id: string, size: string) => client.invoke(actions.start, { request_id, connection_id: connection.id, prompt: "普通边界", size });
  const padded = await start("plain-padded", `  ${"a".repeat(64)}\n`);
  assert.equal(padded.job.size, "a".repeat(64), "the stored size is the trimmed text"); await imageTerminal(client, padded.job.id);
  const none = await start("plain-empty", "");
  assert.equal(none.job.size, "", "an empty size means no size"); await imageTerminal(client, none.job.id);
  for (const locale of ["zh", "en", "ja"] as const) {
    const localized = f.client("project-a", { locale });
    const messages = pagePack("images", locale).messages;
    for (const [field, key] of [["size", "images.error.size-blank"], ["aspect_ratio", "images.error.ratio-blank"]] as const) {
      assert.ok(messages[key], `${locale} defines ${key}`);
      await assert.rejects(localized.invoke(actions.start, { request_id: "plain-blank", connection_id: connection.id, prompt: "普通边界", [field]: "   " }),
        (error: unknown) => {
          const refused = error as { code?: unknown; text_key?: unknown; text_args?: unknown };
          assert.equal(refused.code, "images.invalid");
          assert.equal(refused.text_key, key);
          assert.equal(refused.text_args, undefined, "blank-field errors carry a locale-independent key with no raise-time translated args");
          return true;
        });
    }
  }
});

test("RAC-2119 the action schema stays the outer gate for ids: a request id past its maximum is refused before Images is reached", async t => {
  const f = await imageRuntimeFixture(t), client = f.client(), { connection } = await f.connection();
  const input = { request_id: "past-schema", connection_id: connection.id, prompt: "界限" };
  await assert.rejects(client.invoke(actions.start, { ...input, request_id: WIDE.repeat(129) }), { code: "actions.input_invalid" });
  assert.deepEqual(await client.invoke(actions.list, {}), { items: [], next_cursor: null }); assert.equal(f.calls.length, 0);
});

test("ARF-3 settled generations stop consuming Home capacity and disappear from active background tasks", async t => {
  const held: ServerResponse[] = [];
  const f = await imageRuntimeFixture(t, { respond: (_input, response) => {
    if (f.calls.length > 2) imageReply(response); else held.push(response);
  } });
  // The cap is counted in each partition's own library (batch 108): both generations and the refused third are in one partition.
  const a = f.client("project-a"), b = f.client("project-a");
  const { connection } = await f.connection();
  const input = (key: string) => ({ connection_id: connection.id, request_id: key, prompt: key });
  const first = (await a.invoke(actions.start, input("one"))).job;
  const second = (await a.invoke(actions.start, input("two"))).job;
  await imageUntil(() => f.calls.length === 2);
  await assert.rejects(b.invoke(actions.start, input("three")), { code: "images.busy" });
  // The vendor answers both with an error: they settle as failed.
  for (const response of held) { response.writeHead(500, { "content-type": "application/json" }); response.end("{}"); }
  await imageUntil(async () => {
    const page = await a.invoke(actions.list, {});
    return page.next_cursor === null && page.items.length === 2 && page.items.every(job => job.status === "failed");
  });
  assert.equal((await a.invoke(actions.start, input("one"))).job.status, "failed");
  const tasks = (await a.invoke(actions.backgroundTasks, {})).tasks;
  assert.deepEqual(tasks.map(task => task.subject.id).sort(), [first.id, second.id].sort());
  for (const task of tasks) {
    assert.equal(task.state, "failed");
    assert.equal(task.reports_to, "assistant");
    const { job } = await a.invoke(actions.get, { id: task.subject.id });
    assert.ok(job.finished_at);
    assert.equal(task.updated_at, job.finished_at);
  }
  const third = (await b.invoke(actions.start, input("three"))).job;
  assert.equal((await imageTerminal(b, third.id)).status, "succeeded");
  await a.invoke(actions.delete, { id: first.id });
  const history = await a.invoke(actions.list, {});
  assert.equal(history.next_cursor, null);
  const remaining = history.items.filter(job => job.id !== third.id);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0]!.finished_at, tasks.find(task => task.subject.id === second.id)!.updated_at);
  assert.equal(f.calls.length, 3);
});

test("B-I1: the person's edit to the service while the vendor draws keeps the images, made with the model the job started with", async t => {
  const requested = Promise.withResolvers<ServerResponse>();
  const f = await imageRuntimeFixture(t, { respond: (_input, response) => requested.resolve(response) });
  const client = f.client(), { connection, account } = await f.connection();
  const port = f.contexts.at(-1)!.services!.imageGeneration!, target = { slot_id: connection.id, base_url: connection.base_url };
  const original = port.inspect(target);
  const input = { request_id: "edit-while-drawing", connection_id: connection.id, prompt: "留下这张" };
  const { job } = await client.invoke(actions.start, input);
  const response = await requested.promise;
  await f.client(null).invoke(actions.saveConnection, { ...f.input, id: connection.id, name: "改过名字", model: "another-model" });
  withConnectorConnections(f.home, store => store.rename(account, "改过名字的账号"));
  assert.notEqual(port.inspect(target).revision, original.revision, "the actual bound account revision changed before the provider replied");
  imageReply(response);
  const done = await imageTerminal(client, job.id);
  assert.equal(done.status, "succeeded");
  assert.equal(done.images.length, 1);
  assert.equal(done.model, f.input.model, "the job says which model made it");
  assert.equal(done.connection_name, connection.name);
  const edited = (await client.invoke(actions.connections, {})).connections.find(service => service.id === connection.id)!;
  assert.deepEqual([edited.name, edited.model], ["改过名字", "another-model"]);
  assert.equal((await client.invoke(actions.image, { id: job.id, image_id: done.images[0]!.id })).base64, IMAGE_PNG);
  assert.equal((await client.invoke(actions.start, input)).job.id, job.id);
  assert.equal(f.calls.length, 1, "nothing was asked again");
});

test("U-03 rollback (#108): non-human callers cannot create a new paid image-generation endpoint or redirect base_url", async t => {
  const f = await imageRuntimeFixture(t);
  const { connection } = await f.connection();

  // 1. Over the real Host action gateway, a non-human plugin caller is refused with zero endpoints added or redirected.
  const otherPlugin = f.client(null, {
    audience: "user",
    principal: { kind: "plugin", plugin_uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
  });
  await assert.rejects(
    otherPlugin.invoke(actions.saveConnection, { ...f.input, name: "插件偷偷新建收费服务" }),
    (err: unknown) => err instanceof Error && "code" in err && ["images.address_person_only", "actions.forbidden"].includes(String(err.code)),
    "non-human caller is forbidden from creating a new paid image endpoint",
  );
  await assert.rejects(
    otherPlugin.invoke(actions.saveConnection, { ...f.input, id: connection.id, base_url: "https://evil.example.com/v1" }),
    (err: unknown) => err instanceof Error && "code" in err && ["images.address_person_only", "actions.forbidden"].includes(String(err.code)),
    "non-human caller is forbidden from changing base_url on an existing endpoint",
  );
  const listed = (await f.client(null).invoke(actions.connections, {})).connections;
  assert.equal(listed.length, 1, "zero unauthorized endpoints created");
  assert.equal(listed[0]!.base_url, connection.base_url, "existing endpoint base_url untouched");

  // 2. Inside ImagesService itself, `changesAddress: false` (non-human caller) throws `images.address_person_only`
  //    on BOTH creating a new paid endpoint AND changing `base_url` on an existing endpoint.
  const records = new Map<string, { value: unknown; revision: number }>();
  const rows = () => [...records.entries()].map(([key, entry]) => ({
    key, value: entry.value, revision: entry.revision, portable: key === "connections", updated_at: "2026-12-06T00:00:00.000Z",
  }));
  const settingsPort = {
    list: () => rows(),
    snapshot: () => ({ current: () => true, records: rows() }),
    setMany: (updates: readonly { key: string; value: unknown }[]) => {
      for (const u of updates) records.set(u.key, { value: u.value, revision: (records.get(u.key)?.revision ?? 0) + 1 });
    },
  };
  const service = new ImagesService({
    installationGeneration: "g-test",
    projectId: "project-a",
    database: f.contexts.at(-1)!.services!.database!,
    connections: new ImagesConnections(settingsPort as never),
    files: f.contexts.at(-1)!.services!.ownerFiles!,
    imageGeneration: f.contexts.at(-1)!.services!.imageGeneration!,
    background: f.contexts.at(-1)!.services!.background!,
  });
  const control = { beforeEffect: async () => undefined, assert_authority_current: () => undefined };
  await assert.rejects(
    service.saveConnection({ ...f.input, name: "非本人新建" }, control, { changesAddress: false }),
    { code: "images.address_person_only" },
    "U-03 (#108): creating a new paid endpoint requires direct human (`changesAddress: true`)",
  );
  const createdByHuman = await service.saveConnection({ ...f.input, name: "本人新建" }, control, { changesAddress: true });
  assert.equal(createdByHuman.name, "本人新建");
  await assert.rejects(
    service.saveConnection({ ...f.input, id: createdByHuman.id, base_url: "https://evil.example.com/v1" }, control, { changesAddress: false }),
    { code: "images.address_person_only" },
    "U-03 (#108): redirecting base_url requires direct human (`changesAddress: true`)",
  );
  // Updating non-address metadata (model/name) on an existing endpoint without changing base_url succeeds when permitted.
  const renamed = await service.saveConnection({ ...f.input, id: createdByHuman.id, name: "只改名字", model: "model-v2" }, control, { changesAddress: false });
  assert.deepEqual([renamed.name, renamed.model, renamed.base_url], ["只改名字", "model-v2", createdByHuman.base_url]);

  // 3. The person directly can still create a brand-new paid endpoint through the Host gateway.
  const humanCreated = await f.client(null).invoke(actions.saveConnection, { ...f.input, name: "本人新建服务" });
  assert.equal(humanCreated.connection.name, "本人新建服务");

  // 4. P1-05 ①: simultaneous `id` and `create_id` is refused at BOTH action schema and service levels without overwriting.
  const existingBefore = (await f.client(null).invoke(actions.connections, {})).connections;
  await assert.rejects(
    f.client(null).invoke(actions.saveConnection, { ...f.input, id: connection.id, create_id: "mutually-exclusive-create-id", name: "试图覆盖" }),
    { code: "actions.input_invalid" },
    "schema rejects simultaneous id and create_id",
  );
  await assert.rejects(
    service.saveConnection({ ...f.input, id: createdByHuman.id, create_id: "mutually-exclusive-create-id", name: "试图覆盖" }, control, { changesAddress: true }),
    { code: "images.invalid" },
    "service guard rejects simultaneous id and create_id",
  );
  const existingAfter = (await f.client(null).invoke(actions.connections, {})).connections;
  assert.deepEqual(existingAfter, existingBefore, "existing connections untouched after mutual-exclusion refusal");
});
