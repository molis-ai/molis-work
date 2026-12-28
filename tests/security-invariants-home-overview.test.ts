import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { openPartitionPluginDatabase, partitionOverviewLibraries, partitionPluginScope } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, defineBackgroundTasksAction, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_TABLE, type OverviewReadResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { isProjectReadQuery, overviewRows } from "@molis-ai/molis-work-plugin-sdk";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { openOverviewIndex } from "@molis-ai/molis-work-service-search";
import { writePartitionOverviewRows } from "./fixtures/overview-rows.js";
import { openTestHome } from "./fixtures/test-home.js";

/*
 * S-49 (V17, batch 108 / 113-4): the Home's lists across partitions read only what plugins wrote into `molis_overview_rows` inside
 * their own partition libraries (`databases.partition`). The platform reads read-only, stamps partition and installation, accepts only
 * kinds declared in `overview_projection.kinds`, and keeps rows atomic with the business write. A project's own panels call only
 * read-only project queries.
 */

const ROW = { row_id: "s1", title: "会话", state: "running", waiting: false, updated_at: "2026-11-26T10:00:00.000Z" } as const;

test("S-49 UPP-37 partition overviewRows writes are atomic with the transaction, checked by schema and declared kinds, refused after close, and paginated by the overview index", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Overview", [builtinPluginUuid("coding")]);
  const installId = installIdentity(codingManifest);
  const scope = partitionPluginScope(home.home, project.project_id, codingManifest.plugin_uuid, installId);
  let active = true;
  const opened = openPartitionPluginDatabase(scope, home.home, codingManifest, () => {
    if (!active) throw Object.assign(new Error("plugin stopped"), { code: "actions.forbidden" });
  }, { install_id: installId, installation_generation: "1" });
  t.after(() => opened.close());
  const library = opened.client;

  const ownRows = () => {
    const db = new DatabaseSync(scope.libraryPath(), { readOnly: true });
    try { return db.prepare(`SELECT kind, row_id, state FROM ${OVERVIEW_TABLE} ORDER BY kind, row_id`).all().map(row => ({ ...(row as object) })) as Array<{ kind: string; row_id: string; state: string | null }>; }
    finally { db.close(); }
  };
  const write = (body: (rows: ReturnType<typeof overviewRows>, tx: Parameters<Parameters<typeof library.transaction>[0]>[0]) => void) =>
    library.transaction(tx => body(overviewRows(tx), tx));

  await write(rows => rows.upsert("background_task", ROW));
  assert.deepEqual(ownRows(), [{ kind: "background_task", row_id: "s1", state: "running" }]);

  await assert.rejects(write(rows => rows.upsert("background_task", { ...ROW, updated_at: "2026-02-30T10:00:00+08:00" })), { code: "actions.input_invalid" });
  await write(rows => rows.upsert("background_task", { ...ROW, updated_at: "2028-02-29T00:01:00+08:00" }));
  await write(rows => rows.upsert("background_task", ROW));

  // A rolled-back savepoint undoes its overview write.
  await write((rows, tx) => {
    tx.savepoint(() => { rows.upsert("background_task", { ...ROW, row_id: "undone" }); return { keep: false, value: undefined }; });
  });
  assert.deepEqual(ownRows(), [{ kind: "background_task", row_id: "s1", state: "running" }]);

  // A business write that fails after its row is written rolls back the overview row too.
  await assert.rejects(write(rows => { rows.upsert("background_task", { ...ROW, row_id: "failed" }); throw new Error("refused"); }), { message: "refused" });
  assert.deepEqual(ownRows(), [{ kind: "background_task", row_id: "s1", state: "running" }]);

  // The transaction handle exposes no Host hooks, and platform tables are refused by the SQLite owner boundary.
  await library.transaction(tx => {
    for (const hook of ["beforeCommit", "afterCommit"]) assert.ok(!(hook in tx), `the plugin's handle has no ${hook}`);
  });
  await assert.rejects(library.transaction(tx => { tx.run("DELETE FROM molis_storage_space"); }),
    (error: Error & { code?: string }) => {
      assert.equal(error.code, "ERR_SQLITE_ERROR");
      assert.match(error.message, /not authorized|is prohibited/u);
      assert.doesNotMatch(error.message, /no such table/u, "the table is there: the refusal is the boundary's");
      return true;
    }, "the plugin's SQL cannot write the platform's tables");

  // Invalid kinds or row shapes are rejected by the SDK check before writing.
  await assert.rejects(write(rows => rows.upsert("made-up" as never, ROW as never)), { code: "actions.input_invalid" });
  await assert.rejects(write(rows => rows.upsert("background_task", { ...ROW, state: "made-up" } as never)), { code: "actions.input_invalid" });

  // A kind the Manifest does not declare (`brief`) is ignored by the overview index even if written directly to the library.
  await write(rows => rows.upsert("brief", { row_id: "undeclared", title: "r", summary: "s", updated_at: ROW.updated_at }));
  const descriptors = partitionOverviewLibraries(home.home, [{ partition_id: project.project_id, plugins: [{ install_id: installId, manifest: codingManifest }] }]);
  assert.equal(descriptors.length, 1);
  const index = openOverviewIndex({ homeDirectory: home.home, partitionRoot });
  try {
    const firstRead = index.readLibrary(descriptors[0]!);
    assert.ok(firstRead);
    const kinds = [...firstRead].flatMap(page => page.items.map(row => String(row.kind)));
    assert.deepEqual(kinds, ["background_task"], "only kinds declared in overview_projection.kinds are projected");
  } finally { index.close(); }

  // SLIM-20-L1s: prefix deletion handles astral characters and literal SQL wildcard characters.
  await write(rows => {
    rows.remove("background_task", "s1");
    rows.remove("brief", "undeclared");
    for (const row_id of ["🙂%/a", "🙂%/b", "🙂_/a"]) rows.upsert("background_task", { ...ROW, row_id });
    rows.removePrefix("background_task", "🙂%");
  });
  assert.deepEqual(ownRows().map(row => row.row_id), ["🙂_/a"]);
  await write(rows => rows.remove("background_task", "🙂_/a"));

  // A stopped/unauthorized installation writes nothing.
  active = false;
  await assert.rejects(write(rows => rows.upsert("background_task", ROW)), { code: "actions.forbidden" }, "an installation no longer running writes nothing");
  assert.deepEqual(ownRows(), []);

  // UPP-34: the same installation can commit and project every row, including those on later source pages.
  active = true;
  const ids = Array.from({ length: 501 }, (_, i) => `task-${i}`);
  await write(rows => { for (const id of ids) rows.upsert("background_task", { ...ROW, row_id: id }); });
  const pagedIndex = openOverviewIndex({ homeDirectory: home.home, partitionRoot });
  try {
    const read = pagedIndex.readLibrary(descriptors[0]!);
    assert.ok(read);
    const rowIds: string[] = [];
    for (const page of read) rowIds.push(...page.items.map(row => String(row.row_id)));
    assert.deepEqual(rowIds.sort(), ids.sort(), "every page contains only this installation's rows");
  } finally { pagedIndex.close(); }
});

test("S-49 a project's panels call only read-only project queries: a provider that writes, calls a model or costs money is not one", () => {
  const tasks = defineBackgroundTasksAction("example.tasks", ["example_task"], "示例", ["example:read"]);
  assert.ok(isProjectReadQuery(tasks));
  assert.ok(!isProjectReadQuery({ ...tasks, operation: "command" }));
  assert.ok(!isProjectReadQuery({ ...tasks, action: { ...tasks.action, effect: "local_write" } }));
  assert.ok(!isProjectReadQuery({ ...tasks, action: { ...tasks.action, permissions: ["model:invoke"] } }));
  assert.ok(!isProjectReadQuery({ ...tasks, action: { ...tasks.action, execution: { cost: "metered" } } } as never));
  assert.ok(!isProjectReadQuery({ ...tasks, action: { ...tasks.action, scope: "home" } }));
  assert.ok(!("home_aggregate" in tasks.action), "no action declares a cross-project read any more");
});

test("PR-08 / P0-14 / B2R-02 / P2-3a: POST /api/runtime/overview/read enforces plugin-page, session/account 403s, mid-read project revocation, and control.signal abort propagation", { timeout: 60_000 }, async t => {
  let accountChanged = false;
  let deniedProject = "";
  const home = await openTestHome(t, {
    assertAccountCurrent: () => {
      if (accountChanged) throw new ActionError("space.changed", "ACCOUNT_CHANGED", { kind: "forbidden", text_key: "common.error.forbidden" });
    },
    host: { overviewProjectAccess: (_caller, id) => id !== deniedProject },
  });
  const a = await home.createProject("Overview A", [builtinPluginUuid("coding")]);
  const b = await home.createProject("Overview B", [builtinPluginUuid("coding")]);
  await writePartitionOverviewRows(home.home, a.project_id, codingManifest, rows => rows.upsert("background_task", { ...ROW, row_id: "row-a", title: "A 任务" }));
  await writePartitionOverviewRows(home.home, b.project_id, codingManifest, rows => rows.upsert("background_task", { ...ROW, row_id: "row-b", title: "B 任务" }));

  const postOverview = (headers: Record<string, string | undefined> = {}, signal?: AbortSignal) => {
    const merged: Record<string, string> = {
      origin: home.origin,
      "content-type": "application/json",
      "x-molis-work-control-token": home.controlToken,
      "x-molis-work-idempotency-key": randomUUID(),
    };
    for (const [key, value] of Object.entries(headers)) {
      if (value === undefined) delete merged[key];
      else merged[key] = value;
    }
    return fetch(`${home.origin}/api/runtime/overview/read`, {
      method: "POST",
      headers: merged,
      body: JSON.stringify({ kinds: ["background_task"] }),
      ...(signal ? { signal } : {}),
    });
  };

  // 1. Authorized personal workbench request returns rows from both readable projects.
  const okRes = await postOverview();
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json() as OverviewReadResult;
  assert.deepEqual(okBody.items.map(item => item.row_id).sort(), ["row-a", "row-b"]);

  // 2. Plugin pages and context pages are refused with 403 (plugin-page gate + authorizationSettingsControl).
  for (const header of ["x-molis-plugin-page", "x-molis-context-page"] as const) {
    const res = await postOverview({ [header]: "1" });
    assert.equal(res.status, 403, `${header} must be refused with 403`);
    const body = await res.json() as { code?: string; text_key?: string };
    assert.equal(body.code, "actions.forbidden");
    assert.equal(body.text_key, "workbench.plugin-page.error.access");
  }

  // 3. Missing/invalid control token, invalid page session, cross-origin, and changed account are refused with 403 (PR-08 / P0-14).
  for (const [label, headers] of [
    ["missing token", { "x-molis-work-control-token": undefined }],
    ["wrong token", { "x-molis-work-control-token": "wrong-token" }],
    ["invalid page session", { "x-molis-work-control-token": undefined, "x-molis-work-page-session": "invalid-session" }],
    ["cross origin", { origin: "http://evil.example" }],
  ] as const) {
    const res = await postOverview(headers);
    assert.equal(res.status, 403, `${label} must be refused with 403`);
  }

  let partitionsCalls = 0;
  const originalPartitions = home.host.partitions.bind(home.host);
  let onPartitionsCall: (() => Promise<void> | void) | undefined;
  t.mock.method(home.host, "partitions", async () => {
    partitionsCalls++;
    await onPartitionsCall?.();
    return originalPartitions();
  });

  accountChanged = true;
  const changedRes = await postOverview();
  assert.equal(changedRes.status, 403, "changed account must be refused with 403");
  assert.equal((await changedRes.json() as { code?: string }).code, "space.changed");
  assert.equal(partitionsCalls, 0, "changed account refusal must happen before overview.read executes");
  accountChanged = false;

  // 4. B2R-02: revoking project readability mid-read excludes the revoked project from the in-flight HTTP response.
  const midReadEntered = Promise.withResolvers<void>();
  const midReadRelease = Promise.withResolvers<void>();
  let midReadStep = 0;
  onPartitionsCall = async () => {
    midReadStep++;
    if (midReadStep === 2) {
      midReadEntered.resolve();
      await midReadRelease.promise;
    }
  };
  const midReadPending = postOverview();
  try {
    await midReadEntered.promise;
    deniedProject = a.project_id;
  } finally {
    midReadRelease.resolve();
  }
  const midReadRes = await midReadPending;
  assert.equal(midReadRes.status, 200);
  const midReadBody = await midReadRes.json() as OverviewReadResult;
  assert.deepEqual(midReadBody.items.map(item => item.row_id), ["row-b"], "B2R-02: revoked project must not leak into an in-flight overview read");
  deniedProject = "";
  onPartitionsCall = undefined;

  // 5. P2-3a: client disconnect propagates control.signal into overview.read's ActionCallContext and aborts the in-flight read.
  const abortEntered = Promise.withResolvers<void>();
  const abortRelease = Promise.withResolvers<void>();
  const invokeSettled = Promise.withResolvers<unknown>();
  let observedSignal: AbortSignal | undefined;
  const originalHomeClient = home.host.homeActionClient.bind(home.host);
  t.mock.method(home.host, "homeActionClient", () => {
    const client = originalHomeClient();
    const invoke = client.invoke.bind(client);
    return {
      ...client,
      invoke: async (caller: ActionCallContext, action: Parameters<typeof invoke>[1], input: Parameters<typeof invoke>[2]) => {
        observedSignal = caller.signal;
        try {
          const result = await invoke(caller, action, input);
          invokeSettled.resolve(undefined);
          return result;
        } catch (error) {
          invokeSettled.resolve(error);
          throw error;
        }
      },
    };
  });
  onPartitionsCall = async () => {
    abortEntered.resolve();
    await abortRelease.promise;
  };
  const clientAbort = new AbortController();
  const abortedRequest = postOverview({}, clientAbort.signal).catch(error => error);
  try {
    await abortEntered.promise;
    assert.ok(observedSignal instanceof AbortSignal, "P2-3a: overview.read must receive control.signal on ActionCallContext");
    assert.equal(observedSignal.aborted, false);
    const signalAborted = new Promise<void>(resolve => {
      if (observedSignal!.aborted) resolve();
      else observedSignal!.addEventListener("abort", () => resolve(), { once: true });
    });
    clientAbort.abort();
    await signalAborted;
    assert.equal(observedSignal.aborted, true, "client abort must propagate to control.signal");
    assert.ok(observedSignal.reason instanceof ActionError && observedSignal.reason.code === "actions.cancelled");
  } finally {
    abortRelease.resolve();
    await abortedRequest;
  }
  const invokeRejection = await invokeSettled.promise;
  assert.ok(invokeRejection instanceof ActionError && invokeRejection.code === "actions.cancelled", "overview.read must abort with actions.cancelled when control.signal fires");
});
