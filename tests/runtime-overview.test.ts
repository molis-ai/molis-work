import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openTestHome } from "./fixtures/test-home.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalWebCoreFactory, decideRuntimeRun, singleHomeWebServer, expiredOwnerKey, expiredSeen, markExpiredSeen, runtimeExpiredSeenRequest, runtimeOverview, runtimeRunDecisionRequest, scheduledRunsOf, type RuntimeOverviewPorts, type RunsClient } from "@molis-ai/molis-work-app-local-host";
import { desktopWorkbenchRendererPorts, NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ActionError, defineRunDecisionAction, defineRunsOverviewAction, PERSONAL_SPACE_PROJECT_ID, type ActionDefinition, type ActionView, type RunsOverview,
  type RunsWindow } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { OverviewIndexRow } from "@molis-ai/molis-work-contracts/platform/plugin";
import { scheduleActions, scheduleManifest, type ScheduleItem } from "@molis-ai/molis-work-plugin-schedule";
import { beforeOverviewResponds, observeOverviewRows, writePartitionOverviewRows } from "./fixtures/overview-rows.js";
import { createProject, LocalHostHttpClient, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";

/**
 * RES-05, V17: the partitions' runs come from the overview, where each plugin wrote them as `scheduled_run` rows (no project is asked or
 * opened); the Home's own owners are found by type and asked once. All are put side by side; a Home owner that fails or sends what cannot
 * be drawn is named by its code and costs the others nothing.
 */

const NOW = "2026-11-11T09:00:00.000Z";
const reference = (projectId: string): LocalHostProjectReference => ({ project_id: projectId, storage_key: `/tmp/${projectId}` });
const view = (definition: ActionDefinition, provider: string, projectId: string | null, available = true): ActionView => ({
  capability_id: definition.capability_id, operation: definition.operation, action: definition.action,
  provider: { provider_id: provider, title: provider, kind: "plugin", ...(projectId ? { project_id: projectId, plugin_id: provider } : {}) },
  availability: available ? { available: true } : { available: false, code: "actions.plugin_disabled", reason: "停用了" },
});
const projectDecision = (id: string) => defineRunDecisionAction(`${id}.runs.decide`, id, [], "project");
const homeOverview = defineRunsOverviewAction("assistant.runs.overview", "助理", [], "home");
const homeDecision = defineRunDecisionAction("assistant.runs.decide", "助理", [], "home");
const run = (id: string, due: string, needs: Array<"network" | "model"> = [], project: string | null = PERSONAL_SPACE_PROJECT_ID) =>
  ({ run_id: id, title: id, due_at: due, project_id: project, open: null, needs });
const SCHEDULE_PLUGIN_ID = builtinPluginUuid("schedule");
const FEED_PLUGIN_ID = builtinPluginUuid("feed");
const MANIFESTS = new Map([[SCHEDULE_PLUGIN_ID, { plugin_uuid: SCHEDULE_PLUGIN_ID, name: "定时任务" }], [FEED_PLUGIN_ID, { plugin_uuid: FEED_PLUGIN_ID, name: "Feed 来源" }]]);
/** One `scheduled_run` row as the overview index hands it over. */
const row = (partition: string, plugin: string, id: string, due: string, more: { missed_at?: string; needs?: string[]; open?: { surface: string; id: string } } = {}): OverviewIndexRow =>
  ({ partition_id: partition, install_id: `install-${plugin}`, plugin_id: plugin, kind: "scheduled_run", row_id: id,
    fields: { title: id, due_at: due, updated_at: NOW, needs: more.needs ?? [], open: more.open ?? { surface: plugin, id }, ...(more.missed_at ? { missed_at: more.missed_at } : {}) } });

function harness(rows: readonly OverviewIndexRow[], answers: Record<string, (input: unknown) => unknown>, options: { online?: boolean; model?: boolean; seen?: Record<string, string> } = {}) {
  const calls: string[] = [];
  const projects = [reference("p1"), reference("p2")];
  const projectViews = (projectId: string) => [view(projectDecision("schedule"), SCHEDULE_PLUGIN_ID, projectId), view(projectDecision("fixture"), FEED_PLUGIN_ID, projectId)];
  const answer = (key: string, input: unknown) => { calls.push(key); const respond = answers[key]; if (!respond) throw new ActionError("actions.not_found", "没有", { text_key: "" }); return respond(input); };
  const homeViews = [view(homeOverview, "assistant", null), view(homeDecision, "assistant", null)];
  const client = (scope: string | null): RunsClient => ({
    discover: async () => scope === null ? homeViews : projectViews(scope),
    invoke: async (action, input) => answer(`${scope ?? "home"}:${action.capability_id}`, input),
  });
  const ports: RuntimeOverviewPorts = {
    projectRuns: async window => {
      assert.equal(window.now.toISOString(), NOW);
      assert.equal(window.until.getTime() - window.now.getTime(), 48 * 3_600_000, "the next two days");
      return scheduledRunsOf(rows, MANIFESTS, window);
    },
    within: async (scope, work) => scope === null || projects.some(project => project.project_id === scope) ? work(client(scope)) : undefined,
    now: () => new Date(NOW), online: () => options.online ?? true, model: () => options.model ?? true,
    gaps: () => [{ from: "2026-11-11T01:00:00.000Z", to: "2026-11-11T07:00:00.000Z", cause: "sleep" }],
    expiredSeen: () => options.seen ?? {},
  };
  return { ports, calls };
}

const overview = (source: string, upcoming: unknown[], missed: unknown[] = [], expired = 0, title = source) => (input: unknown) => {
  const window = input as RunsWindow;
  assert.equal(window.now, NOW);
  assert.equal(Date.parse(window.upcoming_until) - Date.parse(window.now), 48 * 3_600_000, "the next two days");
  return { source: { surface: source, title }, upcoming, missed, expired } as RunsOverview;
};

test("RES-05 all visible runs in the upcoming window are available after the twentieth", async () => {
  const runs = Array.from({ length: 21 }, (_, i) => row("p1", SCHEDULE_PLUGIN_ID, "task-" + i,
    new Date(Date.parse("2026-11-11T10:00:00Z") + i * 60_000).toISOString()));
  const { ports } = harness(runs.reverse(), { "home:assistant.runs.overview": () => ({ source: { title: "Home", surface: "assistant" }, upcoming: [], expired: [], missed: [] }) });
  const result = await runtimeOverview(ports);
  assert.deepEqual(result.upcoming.map(item => item.run_id), Array.from({ length: 21 }, (_, i) => "task-" + i));
});

test("RES-05 UPP-37 the partitions' runs are read from the overview and the Home owners asked once; all side by side, sorted, each with where it came from", async () => {
  const title = "Follow up with the project owner.\n".repeat(12) + "Last detail";
  const { ports, calls } = harness([
    row("p1", SCHEDULE_PLUGIN_ID, "t2", "2026-11-11T12:00:00.000Z", { needs: ["model"] }),
    row("p1", SCHEDULE_PLUGIN_ID, "t0", "2026-11-11T06:00:00.000Z", { missed_at: NOW }),
    row("p1", FEED_PLUGIN_ID, "pull", "2026-11-11T10:00:00.000Z", { needs: ["network"] }),
    // Past the two days, or gone by: not listed.
    row("p2", FEED_PLUGIN_ID, "far", "2026-11-14T10:00:00.000Z"), row("p2", SCHEDULE_PLUGIN_ID, "past", "2026-11-11T08:00:00.000Z"),
  ], {
    "home:assistant.runs.overview": overview("assistant", [{ ...run("fu", "2026-11-11T11:00:00.000Z", ["model"]), title }], [{ ...run("fu-old", "2026-11-11T08:00:00.000Z"), missed_at: NOW, title }]),
  });
  const result = await runtimeOverview(ports);
  assert.equal(result.state, "running");
  assert.deepEqual(calls, ["home:assistant.runs.overview"], "only the Home owner is asked; no project is");
  assert.deepEqual(result.upcoming.map(item => [item.run_id, item.project_id, item.source.scope_project_id, item.source.provider_id, item.source.title]), [
    ["pull", "p1", "p1", FEED_PLUGIN_ID, "Feed 来源"], ["fu", PERSONAL_SPACE_PROJECT_ID, null, "assistant", "assistant"], ["t2", "p1", "p1", SCHEDULE_PLUGIN_ID, "定时任务"]], "by time; a partition's run is that partition's");
  assert.deepEqual(result.missed.map(item => [item.run_id, item.source.surface]), [["fu-old", "assistant"]], "partition missed rows are not backfilled (User 12-06 §5.3)");
  assert.equal(result.upcoming.find(item => item.run_id === "fu")?.title, title);
  assert.equal(result.missed[0]?.title, title);
  assert.deepEqual(result.gaps.map(gap => gap.cause), ["sleep"]);
  assert.deepEqual(result.unavailable_sources, []);
});

test("RES-05 a Home owner that fails, times out or answers what cannot be drawn is named by its code; the partitions' runs are listed as usual", async () => {
  const { ports } = harness([row("p2", FEED_PLUGIN_ID, "pull", "2026-11-11T10:00:00.000Z", { needs: ["network"] }), row("p1", SCHEDULE_PLUGIN_ID, "t1", "2026-11-11T11:00:00.000Z", { needs: ["model"] })], {
    "home:assistant.runs.overview": () => { throw new ActionError("assistant.unreadable", "PRIVATE owner words", { text_key: "" }); },
  }, { online: false });
  const result = await runtimeOverview(ports);
  assert.deepEqual(result.upcoming.map(item => [item.run_id, item.waiting]), [["pull", true], ["t1", false]], "without a network the pull waits; the model one does not");
  assert.deepEqual(result.waiting, { network: true, model: false });
  assert.deepEqual(result.unavailable_sources.map(issue => [issue.project_id, issue.provider_id, issue.code]), [[null, "assistant", "assistant.unreadable"]]);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/u, "what an owner said in its error stays out");
  // D8: runtimeOverview has no 2s platform wall-clock kill; explicit provider timeouts are still recorded and caller AbortSignal cancels immediately.
  const timedOut = await runtimeOverview(harness([], { "home:assistant.runs.overview": () => { throw new ActionError("actions.timeout", "provider timed out", { text_key: "" }); } }).ports);
  assert.deepEqual(timedOut.unavailable_sources.map(issue => issue.code), ["actions.timeout"]);
  const cancelled = new AbortController();
  const pendingOverview = runtimeOverview(harness([], { "home:assistant.runs.overview": () => new Promise(() => undefined) }).ports, cancelled.signal);
  cancelled.abort(new Error("overview cancelled"));
  await assert.rejects(pendingOverview, /overview cancelled/);
  const undrawable = await runtimeOverview(harness([], { "home:assistant.runs.overview": () => ({ source: { surface: "bad surface!", title: "x" }, upcoming: [], missed: [], expired: 0 }) }).ports);
  assert.deepEqual(undrawable.unavailable_sources.map(issue => issue.code), ["actions.output_invalid"]);
  // Batch 110 (P1-21): a Home owner returning `project_id: null` is dropped instead of treated as personal space.
  const nullPartition = await runtimeOverview(harness([], { "home:assistant.runs.overview": () => overview("assistant", [run("bad", "2026-11-11T11:00:00.000Z", [], null)]) }).ports);
  assert.deepEqual(nullPartition.upcoming, []);
});

test("RES-05 现在做 and 跳过 go to the decision action of the same owner in the same place (in a partition, its plugin); an owner no longer there is gone", async () => {
  const decided: unknown[] = [];
  const { ports } = harness([], {
    "p1:fixture.runs.decide": input => { decided.push(input); return { state: "started" }; },
    "home:assistant.runs.decide": input => { decided.push(input); return { state: "skipped" }; },
  });
  assert.deepEqual(await decideRuntimeRun(ports, runtimeRunDecisionRequest({ scope_project_id: "p1", provider_id: FEED_PLUGIN_ID, run_id: "pull:1", decision: "run_now" })), { state: "started" });
  assert.deepEqual(await decideRuntimeRun(ports, runtimeRunDecisionRequest({ scope_project_id: null, provider_id: "assistant", run_id: "followup:a:1", decision: "skip" })), { state: "skipped" });
  assert.deepEqual(decided, [{ run_id: "pull:1", decision: "run_now" }, { run_id: "followup:a:1", decision: "skip" }]);
  assert.deepEqual(await decideRuntimeRun(ports, runtimeRunDecisionRequest({ scope_project_id: "closed", provider_id: FEED_PLUGIN_ID, run_id: "pull:1", decision: "skip" })), { state: "gone" });
  assert.deepEqual(await decideRuntimeRun(ports, runtimeRunDecisionRequest({ scope_project_id: "p1", provider_id: "nobody", run_id: "x", decision: "skip" })), { state: "gone" });
  for (const bad of [{ scope_project_id: "p1", provider_id: FEED_PLUGIN_ID, run_id: "x", decision: "later" }, { provider_id: FEED_PLUGIN_ID, run_id: "x", decision: "skip" }])
    assert.throws(() => runtimeRunDecisionRequest(bad), { code: "actions.input_invalid" });
});

test("User 12-06 §5.3 UPP-37 missed partition runs are not listed for backfill or counted in a 7-day expiry window", async () => {
  const asked: Record<string, string | null> = {};
  const told = "2026-11-10T09:00:00.000Z";
  const rows = [
    row("p1", SCHEDULE_PLUGIN_ID, "a", "2026-11-03T10:00:00.000Z", { missed_at: "2026-11-03T10:00:00.000Z" }),
    row("p1", FEED_PLUGIN_ID, "e", "2026-11-11T08:00:00.000Z", { missed_at: "2026-11-11T08:30:00.000Z" }),
  ];
  const result = await runtimeOverview(harness(rows, { "home:assistant.runs.overview": input => { asked.home = (input as RunsWindow).expired_after; return overview("assistant", [], [], 0, "助理定时")(input); } },
    { seen: { [expiredOwnerKey(null, "assistant")]: told } }).ports);
  assert.deepEqual(asked, { home: told });
  assert.deepEqual(result.missed, [], "missed partition runs are never listed for backfill");
  assert.equal(result.expired.count, 0, "7-day expiry window removed");
  assert.throws(() => runtimeExpiredSeenRequest({ through: "later" }), { code: "actions.input_invalid" });
  assert.deepEqual(runtimeExpiredSeenRequest({ through: NOW }), { through: NOW });
});

test("BL-missed-runs-never-expire the marks are kept in the Home owner by owner: a restart reads them back, only the owners told move, never back or past now", t => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-expired-seen-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const a = expiredOwnerKey("p1", FEED_PLUGIN_ID), b = expiredOwnerKey("p2", FEED_PLUGIN_ID), assistant = expiredOwnerKey(null, "assistant");
  assert.deepEqual(expiredSeen(home), {}, "nothing told yet: every expired run still kept is counted once");
  assert.deepEqual(markExpiredSeen(home, NOW, [a, assistant], new Date(NOW)), { [a]: NOW, [assistant]: NOW });
  assert.deepEqual(expiredSeen(home), { [a]: NOW, [assistant]: NOW }, "read back as a restarted Host reads it; p2 was closed and keeps no mark");
  assert.equal(markExpiredSeen(home, "2026-11-01T00:00:00.000Z", [a, b], new Date(NOW))[a], NOW, "an older summary read late does not move a mark back");
  assert.equal(expiredSeen(home)[b], "2026-11-01T00:00:00.000Z", "but gives an owner with none its first");
  assert.equal(markExpiredSeen(home, "2027-01-01T00:00:00.000Z", [a], new Date("2026-11-12T00:00:00.000Z"))[a], "2026-11-12T00:00:00.000Z", "never past now");
  assert.equal(markExpiredSeen(home, NOW, [], new Date("2027-03-01T00:00:00.000Z"))[b], "2026-11-01T00:00:00.000Z",
    "a mark is not dropped for its age: an owner closed for months still keeps what it was told");
  mkdirSync(join(home, "run"), { recursive: true });
  writeFileSync(join(home, "run", "expired-seen.json"), "{ torn");
  assert.deepEqual(expiredSeen(home), {}, "a torn file counts as nothing told");
  writeFileSync(join(home, "run", "expired-seen.json"), JSON.stringify({ schema_version: 2, seen: { [a]: NOW } }));
  assert.deepEqual(expiredSeen(home), {}, "a version this one did not write is not read");
});

test("User 12-06 §5.3 /api/runtime/expired/seen returns 409 on cache miss without writing and overview ignores missed partition rows", async t => {
  const homeA = mkdtempSync(join(tmpdir(), "molis-work-rt-http-a-"));
  const token = "runtime-overview-http-test-token-0123456789";
  const create = createLocalWebCoreFactory({
    withCatalog: withMolisWorkProjectCatalog,
    desktopRenderer: desktopWorkbenchRendererPorts,
    cliAvailability: async () => ({}),
    nativeDesktopBootstrapScript: NATIVE_DESKTOP_BOOTSTRAP_SCRIPT,
    ptyClientFilePath: () => "unused.js",
  });
  const serverA = singleHomeWebServer({ homeDirectory: homeA, controlToken: token }, create);
  t.after(async () => {
    serverA.closeAllConnections();
    await new Promise<void>(resolve => serverA.close(() => resolve()));
    rmSync(homeA, { recursive: true, force: true });
  });
  await new Promise<void>(resolve => serverA.listen(0, "127.0.0.1", resolve));
  const addrA = serverA.address();
  assert.ok(addrA && typeof addrA === "object");
  const originA = `http://127.0.0.1:${addrA.port}`;
  const webA = new LocalHostHttpClient({ origin: originA, controlToken: token });
  const project = await createProject(webA, "Expired Summary Project");
  const openRes = await fetch(`${originA}/projects/${project.project_id}/?openPlugin=${SCHEDULE_PLUGIN_ID}`);
  assert.equal(openRes.status, 200);
  const dueAt = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const missedAt = new Date(Date.now() - 86_400_000).toISOString();
  await writePartitionOverviewRows(homeA, project.project_id, scheduleManifest, rows => rows.upsert("scheduled_run",
    { row_id: `reminder:r1:${dueAt}`, title: "错过提醒", due_at: dueAt, missed_at: missedAt, updated_at: missedAt }));

  const postSeen = async (origin: string, through: string) => {
    const response = await fetch(`${origin}/api/runtime/expired/seen`, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        "x-molis-work-control-token": token,
        "x-molis-work-idempotency-key": randomUUID(),
      },
      body: JSON.stringify({ through }),
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };

  const stale = await postSeen(originA, "2026-11-11T09:00:00.000Z");
  assert.equal(stale.status, 409);
  assert.equal(stale.body.applied, false);
  assert.equal(stale.body.code, "runtime.expired_summary_stale");
  assert.equal(stale.body.text_key, "workbench.runtime-overview.error.summary-stale");
  assert.equal(existsSync(join(homeA, "run", "expired-seen.json")), false);

  const overviewRes = await fetch(`${originA}/api/runtime/overview`);
  assert.equal(overviewRes.status, 200);
  const first = await overviewRes.json() as { missed: unknown[]; expired: { count: number } };
  assert.deepEqual(first.missed, [], "missed partition rows are never backfilled");
  assert.equal(first.expired.count, 0, "no 7-day expiry backfill summary");
});

test("B2R-02 a delayed Home provider cannot retain a revoked project in the runtime response", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const { ports } = harness([
    row("p1", SCHEDULE_PLUGIN_ID, "first", "2026-11-11T10:00:00.000Z"), row("p2", SCHEDULE_PLUGIN_ID, "second", "2026-11-11T10:00:00.000Z"),
    row("p1", SCHEDULE_PLUGIN_ID, "missed", "2026-11-11T06:00:00.000Z", { missed_at: NOW }),
    row("p1", SCHEDULE_PLUGIN_ID, "expired", "2026-10-01T00:00:00.000Z", { missed_at: NOW }),
  ], { "home:assistant.runs.overview": async input => { entered.resolve(); await release.promise; return overview("assistant", [])(input); } });
  let denied = "";
  const pending = runtimeOverview({ ...ports, readableProjects: ids => ids.filter(id => id !== denied), projectRuns: async (...args) => {
    const runs = await ports.projectRuns(...args);
    return runs && { ...runs, refreshing: ["p1"], updating: true };
  } });
  try {
    await beforeOverviewResponds(pending, entered.promise);
    denied = "p1";
  } finally { release.resolve(); }
  const result = await pending;
  assert.deepEqual(result.upcoming.map(run => run.run_id), ["second"]);
  assert.equal(result.updating, undefined, "the only refreshing partition lost access");
  assert.deepEqual(result.missed, []);
  assert.equal(result.expired.count, 0);
  assert.ok(!result.expired.owners.includes(expiredOwnerKey("p1", SCHEDULE_PLUGIN_ID)));
});

test("UPP-30 the runtime panel applies project readability to cached scheduled runs", async t => {
  let denied = "";
  const home = await openTestHome(t, { host: { overviewProjectAccess: (_caller, id) => id !== denied } });
  const a = await home.createProject("A"), b = await home.createProject("B");
  const rows: string[] = [];
  for (const project of [a, b]) {
    const { item } = await home.host.actionClient(project.reference).invoke({ actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["schedule:read", "schedule:write"] },
      scheduleActions.create, { title: project.project_id, instructions: "Read", at: new Date(Date.now() + 3_600_000).toISOString() }) as { item: ScheduleItem };
    rows.push(`task:${item.id}:${item.next_at}`);
  }
  const titles = async () => {
    const result = await fetch(`${home.origin}/api/runtime/overview`);
    assert.equal(result.status, 200);
    return ((await result.json()) as { upcoming: { title: string }[] }).upcoming.map(row => row.title);
  };
  const visible = await titles();
  assert.ok(visible.includes(a.project_id) && visible.includes(b.project_id));
  denied = a.project_id;
  const allowed = await titles();
  assert.ok(!allowed.includes(a.project_id) && allowed.includes(b.project_id));
  denied = "";
  const release = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>();
  const projected = observeOverviewRows(t, home.home, "scheduled_run", rows);
  const query = defineRunsOverviewAction("fixture.pending.runs", "Pending source", [], "home");
  home.host.actionRegistry().registerProvider({ provider: { provider_id: "881393d0-dec8-45ef-83e8-30e9148339e1", title: "Pending", kind: "system" }, definitions: [query],
    handlers: [{ ...query, async handle() { entered.resolve(); await release.promise; return { source: { title: "Pending", surface: "pending" }, upcoming: [], missed: [], expired: 0 }; } }] });
  const inFlight = titles();
  try {
    await beforeOverviewResponds(inFlight, entered.promise, projected);
    await home.web.delete(`/api/settings/projects/${a.project_id}/plugins`, { plugin_id: SCHEDULE_PLUGIN_ID, expected_revision: await projectPluginRevision(home.web, a.project_id) });
  } finally { release.resolve(); }
  const afterRemoval = await inFlight;
  assert.ok(!afterRemoval.includes(a.project_id) && afterRemoval.includes(b.project_id), "B2R-02: removal while the Home run source waits applies to this response");
});

test("PR-08 / P0-14: decideRuntimeRun enforces readableProjects before waking a project, and HTTP write routes check session/account authority", async t => {
  const woken: Array<string | null> = [];
  const { ports } = harness([], { "p1:feed.runs.decide": () => ({ state: "started" }) });
  const guarded = {
    readableProjects: (ids: readonly string[]) => ids.filter(id => id !== "p1"),
    within: async <T>(projectId: string | null, work: (client: RunsClient) => Promise<T>) => {
      woken.push(projectId);
      return ports.within(projectId, work);
    },
  };
  const refused = await decideRuntimeRun(guarded, runtimeRunDecisionRequest({ scope_project_id: "p1", provider_id: FEED_PLUGIN_ID, run_id: "pull:1", decision: "run_now" }));
  assert.deepEqual(refused, { state: "gone" });
  assert.deepEqual(woken, [], "unreadable project must never be woken");

  const { handleRuntimeOverviewHttp } = await import("../apps/local-host/dist/runtime-overview-http.js");
  const { Readable } = await import("node:stream");
  const { IncomingMessage, ServerResponse } = await import("node:http");
  const home = mkdtempSync(join(tmpdir(), "molis-rt-p0-14-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const makePost = (urlPath: string, body: unknown) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: "POST",
      url: urlPath,
      headers: { "content-type": "application/json" },
      aborted: false,
    }) as unknown as InstanceType<typeof IncomingMessage>;
    const res = new ServerResponse(req);
    return { req, res };
  };
  const host = { lifecycle: () => "running", overviewReadable: () => [] } as unknown as Parameters<typeof handleRuntimeOverviewHttp>[3];
  const deny = () => { throw new ActionError("space.changed", "ACCOUNT_CHANGED", { kind: "forbidden", text_key: "common.error.forbidden" }); };
  const decideCall = makePost("/api/runtime/runs/decide", { scope_project_id: "p1", provider_id: FEED_PLUGIN_ID, run_id: "pull:1", decision: "run_now" });
  assert.equal(await handleRuntimeOverviewHttp(decideCall.req, decideCall.res, new URL("http://127.0.0.1/api/runtime/runs/decide"), host, home, deny), true);
  assert.equal(decideCall.res.statusCode, 403);
  const seenCall = makePost("/api/runtime/expired/seen", { through: NOW });
  assert.equal(await handleRuntimeOverviewHttp(seenCall.req, seenCall.res, new URL("http://127.0.0.1/api/runtime/expired/seen"), host, home, deny), true);
  assert.equal(seenCall.res.statusCode, 403);
  assert.equal(existsSync(join(home, "run", "expired-seen.json")), false);
});
