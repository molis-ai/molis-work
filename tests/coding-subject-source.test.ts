import assert from "node:assert/strict";
import test from "node:test";
import type { ActionSubjectContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { codingSdkRuntime } from "./fixtures/coding-sdk-runtime.js";
import { noEffect } from "./fixtures/coding-sessions.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";

test("a Coding reference preserves long replies across pages and identifies the earlier rounds it leaves out", { timeout: 90_000 }, async t => {
  const f = await codingSdkRuntime(t);
  await f.create("history");
  const reply = "问答".repeat(610) + "🌿保留文末";
  f.answerModel(async () => cogniaModelResponse(reply));
  for (let i = 1; i <= 4; i++) {
    const response = await f.call("/sessions/history/runs", { intent: "discuss", workspace_id: "work",
      provider_id: "fixture", model_id: "fixture", task: "任务编号" + i });
    assert.equal(response?.status, 200, JSON.stringify(response?.body));
    const { run } = response!.body as { run: { ref: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRunRef } };
    const deadline = Date.now() + 15_000;
    while ((await f.adapter.read(run.ref)).phase !== "completed") {
      assert.ok(Date.now() < deadline, "the SDK round must settle");
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
  const read = async (route: string, query: Record<string, string>) => {
    const result = await f.platform.router().dispatch({ method: "GET", actor_id: "web-user", query,
      pathname: "/api/plugins/" + builtinPluginUuid("coding") + "/sessions/history/" + route });
    assert.equal(result?.status, 200, JSON.stringify(result?.body));
    return result!.body;
  };
  let page = await read("subject", { page_size: "750" }) as ActionSubjectContext;
  let content = page.content;
  assert.ok(page.next_cursor);
  while (page.next_cursor) {
    page = await read("subject", { cursor: page.next_cursor }) as ActionSubjectContext;
    content += page.content;
  }
  assert.equal(content.split(reply).length - 1, 3);
  assert.doesNotMatch(content, /任务编号1/);
  assert.match(content, /前 1 轮未列出.*coding\.runs\.list.*session_id=history.*before=1/);
  const earlier = await read("runs", { before: "1" }) as { runs: unknown[]; runs_offset: number };
  assert.equal(earlier.runs_offset, 0);
  assert.equal(earlier.runs.length, 1);
  assert.match(JSON.stringify(earlier.runs[0]), /任务编号1/);
});

test("A4-K changing next intent invalidates the source atomically; a failed write and concurrent edits keep the saved inputs and source", async t => {
  let fail = false, hold = false;
  let started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const f = await codingSdkRuntime(t, { wrapCoding: definition => ({ ...definition, start: context => {
    const services = context.services!;
    // Coding keeps the next-round settings in its own library (`services.database`): the fault comes after the transaction's SQL ran.
    const database = services.database!;
    return definition.start({ ...context, services: { ...services,
      database: { ...database, transaction: (beforeEffect, write) => database.transaction(async () => { await beforeEffect(); if (hold) { hold = false; started.resolve(); await release.promise; } },
        tx => { const result = write(tx); if (fail) throw new Error("configuration write fault after SQL"); return result; }) },
    } });
  } }) });
  const created = await f.create("s1"), pid = created.project_id;
  const config = (intent: string) => ({ intent, provider_id: "fixture", model_id: "fixture", workspace_id: "work" });
  const read = async () => (await f.call("/sessions/s1/subject"))!.body as ActionSubjectContext;
  const before = await read();
  const changed = await f.call("/sessions/s1", { configuration: config("discuss") }, "PATCH");
  assert.equal(changed!.status, 200); const first = f.sessions.get(pid, "s1"), material = await read();
  assert.notEqual(first.updated_at, created.updated_at); assert.notEqual(material.revision, before.revision);
  assert.match(material.content, /下一轮方式：discuss/);
  fail = true;
  const failed = await f.call("/sessions/s1", { configuration: config("review") }, "PATCH");
  assert.equal(failed!.status, 500); assert.doesNotMatch(JSON.stringify(failed!.body), /configuration write fault/, "an internal fault is not quoted to the page (C-02)"); fail = false;
  assert.deepEqual(f.sessions.get(pid, "s1"), first, "the transaction's timestamp rolls back");
  assert.deepEqual(await read(), material, "the same actual SQLite transaction rolls back the private configuration write too");
  const original = await f.sessions.inputs.write(noEffect, "s1", 0, { draft: "保留原稿" });
  hold = true;
  const edit = { configuration: config("review"), expected_input_revision: original.revision, draft: "本次草稿" };
  const saving = f.call("/sessions/s1", edit, "PATCH");
  await started.promise;
  await f.sessions.rename(noEffect, pid, "s1", "另一个窗口", new Date(Date.parse(first.updated_at) + 1).toISOString());
  release.resolve();
  assert.equal((await saving)!.status, 409);
  assert.equal(f.sessions.get(pid, "s1").title, "另一个窗口");
  assert.deepEqual(f.sessions.inputs.read("s1"), { draft: "保留原稿", question_drafts: {}, revision: original.revision });
  assert.equal(JSON.parse(f.sessions.configuration("s1")!).intent, "discuss");
  const retry = await f.call("/sessions/s1", edit, "PATCH");
  assert.equal(retry!.status, 200);
  assert.deepEqual(f.sessions.inputs.read("s1"), { draft: "本次草稿", question_drafts: {}, revision: original.revision + 1 });
  assert.equal(JSON.parse(f.sessions.configuration("s1")!).intent, "review");
  started = Promise.withResolvers<void>(); release = Promise.withResolvers<void>();
  hold = true;
  const pending = f.call("/sessions/s1", { configuration: config("execute") }, "PATCH");
  await started.promise; await f.sessions.archive(noEffect, pid, "s1", "2026-11-04T00:00:00Z"); release.resolve();
  const conflict = await pending;
  assert.equal(conflict!.status, 409);
  assert.equal(f.sessions.get(pid, "s1").archived, true);
  assert.deepEqual((await f.call("/sessions/s1/subject-state"))!.body, { subject: { kind: "coding_session", id: "s1" }, state: "archived" });
  // Details still reveal the saved next-round configuration to the owner; no new execute intent was committed.
  const detail = await f.call("/sessions/s1");
  assert.equal(detail!.status, 200); assert.ok(JSON.stringify(detail!.body).includes('"intent":"review"'));
});


test("A4-K intent and unchanged title in one frozen-millisecond PATCH cannot restore the old source revision", async t => {
  const f = await codingSdkRuntime(t);
  const first = await f.create("s1"), at = new Date("2026-11-04T01:00:00.000Z");
  t.mock.timers.enable({ apis: ["Date"], now: at });
  const created = await f.sessions.create(noEffect, { project_id: first.project_id, session_id: "mixed", title: "mixed", runtime_id: "prologue", at: at.toISOString() });
  const before = await f.call("/search/entries");
  const changed = await f.call("/sessions/mixed", { title: "mixed", configuration: { intent: "review", provider_id: "fixture", model_id: "fixture", workspace_id: "work" } }, "PATCH");
  assert.equal(changed!.status, 200);
  assert.ok(f.sessions.get(first.project_id, "mixed").updated_at > created.updated_at, "the mixed request keeps its source invalidation");
  assert.notDeepEqual((await f.call("/search/entries"))!.body, before!.body);
});

test("A4-K the actual Coding subject reader rejects archive after its last asynchronous SDK history read", { timeout: 30_000 }, async t => {
  const { agentHostCapabilities } = await import("@molis-ai/molis-work-contracts/services/agent-host");
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(); let hold = true;
  const f = await codingSdkRuntime(t, { wrapCoding: definition => ({ ...definition, start: context => {
    const services = context.services!, actions = services.actions!;
    const controlled = new Proxy({ ...actions }, { get(target, key, receiver) {
      if (key !== "invoke") return Reflect.get(target, key, receiver);
      return async (...args: Parameters<typeof actions.invoke>) => {
        const result = await actions.invoke(...args);
        if (hold && args[0].capability_id === agentHostCapabilities.readSession.capability_id) { hold = false; started.resolve(); await release.promise; }
        return result;
      };
    } });
    return definition.start({ ...context, services: { ...services, actions: controlled } });
  } }) });
  const row = await f.create("s1"), install = f.platform.supervisor.state("4195638c-0ef3-4d89-9f95-e97baad5e8c8")!.install_id!;
  const session = await f.adapter.createSession({ project_id: row.project_id, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: install, actor_id: "web-user", directory: { canonical_path: f.home, realpath_verified: true }, title: "guarded source" });
  await f.sessions.setRuntimeSession(noEffect, row.project_id, row.session_id, session.session_id, new Date().toISOString());
  const pending = f.call("/sessions/s1/subject");
  const reached = await Promise.race([started.promise.then(() => true), pending.then(result => { t.diagnostic("A4_SOURCE_BEFORE_HOLD " + JSON.stringify(result)); return false; })]);
  assert.equal(reached, true, "the actual source reaches the controlled SDK history read");
  await f.sessions.archive(noEffect, row.project_id, row.session_id, new Date().toISOString()); release.resolve();
  const result = await pending;
  assert.equal(result!.status, 503);
  assert.ok(JSON.stringify(result!.body).includes("coding.subject_archived"));
  assert.ok(!JSON.stringify(result!.body).includes("状态："), "the captured original body is not delivered");
});
