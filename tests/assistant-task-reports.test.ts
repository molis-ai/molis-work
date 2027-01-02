import { toldNow } from "./fixtures/told-now.js";
import { runBackgroundWork, runWithLocale } from "@molis-ai/molis-work-host-base";
import { attentionChanged, onAttentionChangeOf } from "@molis-ai/molis-work-service-attention";
import { currentPluginTextCall, runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { defineBackgroundTasksAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { systemTextOf } from "./fixtures/prompt-body.js";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBaselineHomeSqlite, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import type { ActionDefinition, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BackgroundTaskRow, BackgroundTasksReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { backgroundTaskRow } from "@molis-ai/molis-work-service-mainline";
import { reply } from "./fixtures/fixture-replies.js";
import { answeringTitles } from "./fixtures/background-calls.js";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { homePrompts, ASSISTANT_AGENT, ASSISTANT_REPORT_ROLE_ID, ASSISTANT_STORE_BASELINE, ASSISTANT_STORE_NAME, AssistantReportRounds, AssistantService, AssistantStore, AssistantTaskReports, LocalHost, REPORT_SURFACE, assistantRoundActions, reportOnlyAuthority, reportTurn, roundGetsSidePanel, type TaskReport } from "@molis-ai/molis-work-app-local-host/testing";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

// specs/work-line contract-design §9 and spec.md (user decisions 2026-11-15, 2026-12-01): a task no conversation started marks its
// row `reports_to: "assistant"`; once the table shows it ended, the system opens a new conversation in the project and the Assistant
// runs one round in it that only reports (PWA-155), once across restarts (PWA-157), and that round can read but not act.

type StoredWork = ReturnType<AssistantStore["create"]>;
const P = { project_id: "p", storage_key: "memory:p" }, Q = { project_id: "q", storage_key: "memory:q" };
/** The conversations the system opens for reports, as the service opens them: a new work in the project, titled by what ended. */
const opener = (store: AssistantStore, opened: StoredWork[] = []) => async (project: typeof P, title: string, pending: NonNullable<StoredWork["report"]>["pending"] = []) => {
  const work = store.create({ actor_id: "user", title, scope: project.project_id, project_ref: project, report: { pending }, origin: { surface: REPORT_SURFACE, title: "后台任务汇报" } });
  opened.push(work);
  return work;
};

/** What a started round leaves in the store, as the dispatcher's own `addRound` does: the conversation then has its first round. */
const roundIn = (store: AssistantStore, work: StoredWork, text: string) =>
  store.addRound(work.work_id, { run_id: `run-${work.work_id}`, text, materials: [], context: null, started_at: new Date().toISOString(), written_by: "host", report_only: true });

const SOURCE = { capability_id: "demo.tasks", provider_id: "plugin:demo" };
const ORIGIN = { surface: "demo", title: "示例", icon: "list" };
const task = (over: Record<string, unknown> = {}) => ({ subject: { kind: "demo_task", id: "t1" }, title: "整理周报", state: "done", details: [], waiting: false, updated_at: "2026-11-15T10:00:00.000Z",
  executor: { kind: "plugin", label: "示例" }, serves: [], scope: "project", commands: [], decisions: [], open: null, reports_to: "assistant", ...over });
const row = (over: Record<string, unknown> = {}) => backgroundTaskRow(task(over), SOURCE, ORIGIN, ["demo_task"])!;
const table = (...tasks: BackgroundTaskRow[]): BackgroundTasksReadResult => ({ tasks, issues: [] });

test("PWA-155 a deferred plugin change does not take the publisher's expired language into the task table or report", async t => {
  installHostUiText();
  const seen: string[] = [];
  const source = () => runBackgroundWork("en", () => uiText.text("workbench.assistant-line.assistant"));
  const watcher = new AssistantTaskReports({
    changes: onAttentionChangeOf,
    table: async id => { seen.push(id, source()); return table(row()); },
    report: async batch => { seen.push(batch.project_id, source()); return "reported"; },
  });
  watcher.start();
  t.after(() => watcher.close());
  const definition = defineBackgroundTasksAction("demo.tasks", ["demo_task"], "示例", []);
  runInPluginAction({ install_id: "demo", installation_generation: "g1", definition,
    caller: { actor_id: "person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "p",
      permissions: [], signal: new AbortController().signal, beforeEffect: async () => {}, locale: "zh" } }, () => {
    attentionChanged("p");
    assert.ok(currentPluginTextCall()?.live);
  });
  await new Promise<void>(resolve => setImmediate(resolve));
  await watcher.idle();
  assert.deepEqual(seen, ["p", "Assistant", "p", "Assistant"]);
});

test("PWA-155 a row may say it reports to the Assistant, and says nothing else there", () => {
  assert.equal(row().reports_to, "assistant");
  assert.equal(backgroundTaskRow(task({ reports_to: undefined }), SOURCE, ORIGIN, ["demo_task"])?.reports_to, undefined);
  assert.equal(backgroundTaskRow(task({ reports_to: "goals" }), SOURCE, ORIGIN, ["demo_task"]), null, "only the Assistant is a place to report to");
});

function reports(tables: Map<string, BackgroundTasksReadResult>, answer: (report: TaskReport) => "reported" | "later" | "none" = () => "reported") {
  let listener: ((projectId: string | null) => void) | undefined;
  const asked: TaskReport[] = [], read: string[] = [];
  const watcher = new AssistantTaskReports({ table: async id => { read.push(id); return tables.get(id) ?? table(); },
    changes: next => { listener = next; return () => { listener = undefined; }; }, report: async report => { asked.push(report); return answer(report); } });
  watcher.start();
  return { watcher, asked, read, change: async (projectId: string | null) => { listener?.(projectId); await watcher.idle(); }, listening: () => Boolean(listener) };
}

test("PWA-155 PWA-157 an ended task that reports to the Assistant is reported once, from the project that changed, and nothing else is", async () => {
  const tables = new Map([["p", table(row(), row({ subject: { kind: "demo_task", id: "t2" }, state: "running" }), row({ subject: { kind: "demo_task", id: "t3" }, reports_to: undefined }))]]);
  const { watcher, asked, read, change, listening } = reports(tables);
  await change(null);
  assert.deepEqual(read, [], "the Assistant's own store changing reads no table while nothing waits");
  await change("p");
  assert.deepEqual(asked.map(one => [one.project_id, one.tasks.map(task => [task.row.subject.id, task.end])]), [["p", [["t1", "done"]]]], "only the ended row that reports here: not the running one, not the unmarked one");
  await change("p");
  assert.equal(asked.length, 1, "the same end is reported once");
  tables.set("p", table(row({ state: "failed", updated_at: "2026-11-15T11:00:00.000Z" })));
  await change("p");
  assert.deepEqual(asked.map(one => one.tasks.map(task => task.end)), [["done"], ["failed"]], "a new end of it is a new report");
  watcher.close();
  assert.equal(listening(), false, "closed, it hears nothing more");
});

test("PWA-157 a report whose round could not start yet is looked at again when the Assistant's store changes, and told once", async () => {
  let busy = true;
  const { asked, change } = reports(new Map([["p", table(row())]]), () => busy ? "later" : "reported");
  await change("p");
  assert.equal(asked.length, 1);
  busy = false;
  await change(null);
  assert.equal(asked.length, 2, "the Assistant's store changed (its round ended): looked at again");
  await change(null);
  assert.equal(asked.length, 2, "and once reported, not again");
});

const view = (id: string, operation: "query" | "command") => ({ capability_id: id, operation, provider: { provider_id: "plugin:demo" }, action: { title: id } }) as ActionView;

test("PWA-156 the report's round reads and does nothing else: no command, no sub-task, no proposal, no delivery, no memory", async () => {
  const invoked: string[] = [];
  const full = { manifest: {}, prompts: {}, authorizedDirectories: [], actions: async () => ({
    discover: async () => [view("demo.read", "query"), view("demo.write", "command")],
    delegate: {}, deliver: {}, memory: { list: async () => [] }, offer: async () => ({ offer_id: "o" }), direct: () => true,
    invoke: async (reference: { capability_id: string }) => { invoked.push(reference.capability_id); return { ok: true }; } }) } as unknown as AgentStartAuthority;
  const client = await reportOnlyAuthority(full).actions!("prologue");
  assert.deepEqual((await client.discover()).map(one => one.capability_id), ["demo.read"], "only what reads is offered");
  for (const missing of ["delegate", "deliver", "memory", "offer"] as const) assert.equal(client[missing], undefined, `${missing} is not given`);
  assert.equal(client.direct?.(view("demo.write", "command")), false);
  assert.deepEqual(await client.invoke({ capability_id: "demo.read", provider_id: "plugin:demo" }, {}), { ok: true });
  await assert.rejects(client.invoke({ capability_id: "demo.write", provider_id: "plugin:demo" }, {}), (error: { code?: string }) => error.code === "assistant.action_revoked");
  assert.deepEqual(invoked, ["demo.read"], "a command is refused before it reaches its provider");
});

test("PWA-156 the report's round runs as a read-only role with no host tools, and never drives the side panel's browser", () => {
  const role = ASSISTANT_AGENT.roles.find(one => one.role_id === ASSISTANT_REPORT_ROLE_ID);
  assert.equal(role?.execution, "read-only", "queries only, a browser only looked at");
  assert.deepEqual(role?.host_tools, [], "it waits on nothing and asks nothing: no host tool, so it takes up no continuation of the conversation");
  assert.deepEqual(role?.prompts, ["assistant-base", "assistant-round"], "read-only report role omits the work prompt whose tools are unavailable");
  // The Host attaches the side panel only to a round its caller gave it; a report's round is never given it.
  const work = { work_id: "w", title: "整理周报", scope: { kind: "project", project_id: "p" }, project_ref: P } as never;
  assert.equal(roundGetsSidePanel(work, true), false, "a report's round never drives the side panel");
  assert.equal(roundGetsSidePanel(work, undefined), true, "the Assistant's own round keeps the side panel");
  assert.equal(roundGetsSidePanel({ delegated_by: { taskboard_id: "b", node_id: "n", title: "t", acceptance: "a" } }, undefined), false, "a work delegated in the background does not drive it");
});

// PWA-133: a task no conversation started is reported once, in a new conversation the system opens for it.
test("PWA-155 PWA-157 the Assistant tells the person once and starts one round that only reports, in a conversation opened for the report", async () => {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  let refuse: Error | undefined;
  const started: Array<{ work: string; text: string; facts: {title:string; outcome:string; detail?:string}[] }> = [], followed = new Set<string>(), opened: StoredWork[] = [];
  const rounds = (on: AssistantStore) => new AssistantReportRounds({ firstRun: async () => assert.fail("no session created in this fixture"), store: on, actorId: "user", open: opener(on, opened),
    start: async (work, text, facts) => { if (refuse) throw refuse; roundIn(on, work, text); started.push({ work: work.work_id, text, facts }); }, followed: async () => followed });
  const reportRounds = rounds(store);
  const report: TaskReport = { project_id: "p", tasks: [{ row: row(), end: "done" }] };
  try {
    assert.equal(await reportRounds.report(report, P), "reported");
    assert.deepEqual(opened.map(work => [work.title, work.scope]), [["整理周报", { kind: "project", project_id: "p" }]], "a new conversation in the project, named by what ended");
    assert.deepEqual(started.map(one => one.work), [opened[0]!.work_id]);
    assert.deepEqual(started[0]!.facts.map(({ title, outcome }) => [title, outcome]), [["整理周报", "done"]]);
    assert.match(started[0]!.text, /整理周报/);
    const notices = () => (db.prepare("SELECT channel_id AS kind, work_id FROM notifications").all() as Array<{ kind: string; work_id: string }>).map(one => [one.kind, one.work_id]);
    assert.deepEqual(notices(), [["done", opened[0]!.work_id]], "the notice opens the conversation the report is in");
    // A round that could not start yet: the report waits and nothing is marked told. The conversation opened for it stays as it was,
    // like any conversation whose first round did not start, and the retry goes on in it.
    const other: TaskReport = { project_id: "p", tasks: [{ row: row({ title: "核对发票", subject: { kind: "demo_task", id: "t9" } }), end: "failed" }] };
    refuse = Object.assign(new Error("busy"), { code: "assistant.state" });
    assert.equal(await reportRounds.report(other, P), "later");
    assert.deepEqual([opened.length, notices().length], [2, 1]);
    refuse = undefined;
    assert.equal(await reportRounds.report(other, P), "reported");
    assert.deepEqual([opened.length, started.at(-1)!.work], [2, opened[1]!.work_id], "the retry goes on in the conversation opened for it, not another");
    assert.equal(store.get("user", opened[1]!.work_id).title, "核对发票");
    assert.deepEqual(store.list("user").map(work => work.work_id).sort(), [opened[0]!.work_id, opened[1]!.work_id].sort());
    // PWA-155: a job a conversation started and follows is that conversation's news, matched by exact (provider_id, job_id).
    followed.add(AssistantReportRounds.followedKey("plugin:demo", "t7"));
    assert.equal(await reportRounds.report({ project_id: "p", tasks: [{ row: row({ subject: { kind: "demo_task", id: "t7" } }), end: "done" }] }, P), "none");
    assert.deepEqual([started.length, notices().length, opened.length], [2, 2, 2], "nothing opened, started or told");
    // Same job_id under a different provider_id belongs to that other provider and must still be reported.
    const foreignRow = backgroundTaskRow(task({ subject: { kind: "demo_task", id: "t7" }, title: "另一插件同号任务" }), { capability_id: "other.tasks", provider_id: "plugin:other" }, ORIGIN, ["demo_task"])!;
    assert.equal(await reportRounds.report({ project_id: "p", tasks: [{ row: foreignRow, end: "done" }] }, P), "reported");
    assert.deepEqual([started.length, notices().length, opened.length], [3, 3, 3], "cross-provider task with colliding subject.id is reported");
    // Restarted: the same end is not reported again.
    assert.equal(await rounds(new AssistantStore(db)).report(report, P), "none");
    assert.deepEqual([started.length, notices().length, opened.length], [3, 3, 3]);
  } finally { db.close(); }
});

test("PWA-156 the Assistant opens each report's conversation and starts its round as the Host, with a round that only reports", async () => {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  const host = { adapter: () => ({ readSession: async () => ({ latest_run: null }) }) };
  const service = new AssistantService(store, { personalSpace, host: async () => host as never, authority: async () => { throw new Error("not reached"); } }, "user");
  const intents: unknown[] = [];
  service.dispatcher.dispatch = async (...args: Parameters<typeof service.dispatcher.dispatch>) => { intents.push(args[8]); roundIn(store, args[0], args[1]); return {} as never; };
  try {
    await assert.rejects(service.reports.report({ project_id: "p", tasks: [{ row: row(), end: "done" }] }, Q), { code: "assistant.scope" });
    assert.deepEqual([store.list("user").length, intents.length], [0, 0]);
    assert.equal(await service.reports.report({ project_id: "p", tasks: [{ row: row(), end: "done" }] }, P), "reported");
    assert.equal(await service.reports.report({ project_id: "p", tasks: [{ row: row({ subject: { kind: "demo_task", id: "t2" }, title: "导出名单" }), end: "done" }] }, P), "reported");
    assert.deepEqual(intents, ["整理周报", "导出名单"].map(title => ({
      byHost: true, report_only: true, event: { source: "report", tasks: [{ origin: "示例", source: SOURCE, title, outcome: "done", detail: undefined }] },
    })), "as the Host, a round that only reports");
    assert.deepEqual(store.list("user").map(work => [work.title, work.project_ref.project_id]).sort(), [["导出名单", "p"], ["整理周报", "p"]], "each report its own conversation, kept in the project");
  } finally { service.continuations.close(); db.close(); }
});

// Batch 97-1 (specs/post-anticorruption-roadmap/reference/batches/97.md): a round that only reports is no step the work took by itself. It neither
// counts toward the rounds in a row a work may go on alone under its personal budget nor starts that count again.
const projectWork = (store: AssistantStore) => {
  const work = store.create({ actor_id: "user", title: "周报", scope: "p", project_ref: P, origin: null });
  return store.update("user", work.work_id, null, { session_id: "s-main" });
};
const roundOf = (runId: string, over: Record<string, unknown> = {}) => ({ run_id: runId, text: "t", materials: [], context: null, started_at: new Date().toISOString(), ...over });

for (const [race, name] of [
  ["ordinary turn", "a late report cannot become a supplement to the person's first turn"],
  ["page", "a page with the same surface keeps its own caption, work and authority"],
  ["round", "a restart after runtime acceptance repairs the missing report round and sends only new tasks"],
  ["notice", "a restart during notices never starts an accepted report again"],
  ["archive", "a restart after archiving an interrupted report does not replay it"],
  ["speaking", "a restart after the person continued a report restores its first turn in order"],
  ["live", "a restart while the accepted report is still running keeps the person out of that round"],
  ["empty", "a restart reconciles a report even if the task table is empty"],
  ["none", "the report's round, started the real way (the service's own report, the Host's start), is stored marked as one that only reports"],
] as const) test(`RRC-01 ${name}`, { timeout: 90_000 }, async t => {
  installHostUiText();
  const home = await mkdtemp(join(tmpdir(), "molis-report-real-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const prompts = homePrompts(home), reportKey = "system:assistant/round.report-only";
  const instruction = prompts.definition("system:assistant", "round.report-only").body;
  const calls: string[] = [], systems: string[] = [];
  const releaseModel = Promise.withResolvers<void>(), inReport = Promise.withResolvers<void>();
  t.signal.addEventListener("abort", () => releaseModel.resolve(), { once: true });
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    calls.push(JSON.stringify(body.messages));
    systems.push(systemTextOf(body));
    if (race === "live" && calls.length === 1) { inReport.resolve(); await releaseModel.promise; }
    if (calls.at(-1)!.includes("PERSON_RUNNING")) await releaseModel.promise;
    return reply(undefined, "整理周报已经办完。");
  }));
  const openRuntime = async () => {
    const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts, reviews: queue });
    const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "io.molis.work.report-rounds", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
      modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
    host.register(adapter);
    return { adapter, host };
  };
  const openStore = () => openBaselineHomeSqlite(home, ASSISTANT_STORE_NAME, ASSISTANT_STORE_BASELINE);
  let { adapter, host } = await openRuntime();
  let db = openStore();
  const store = new AssistantStore(db);
  const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => host,
    authority: async work => assistantRoundActions(local, work, undefined, undefined, service.delegation(work)), projectTitle: async () => "项目" }, "user");
  try {
    const report: TaskReport = { project_id: "p", tasks: [{ row: row(), end: "done" }] };
    if (race !== "page" && race !== "ordinary turn" && race !== "none") {
      const speaks = race === "speaking" || race === "live";
      const missingRound = race === "round" || speaks;
      const interrupted = () => { throw new Error("report interrupted"); };
      const fault = missingRound ? t.mock.method(store, "addRound", interrupted) : t.mock.method(store.notices, "raise", interrupted);
      try { await assert.rejects(service.reports.report(report, P), /report interrupted/u); }
      finally { fault.mock.restore(); }
      const [first] = store.list("user");
      assert.ok(first?.session_id);
      const ref = { runtime_id: "prologue", session_id: first.session_id };
      const started = (await adapter.readSession(ref)).latest_run!;
      assert.equal(started.frozen.role_id, ASSISTANT_REPORT_ROLE_ID);
      if (race === "live") await inReport.promise;
      else for (let i = 0; i < 300 && (await adapter.read(started.ref)).phase === "running"; i++) await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(store.rounds(first.work_id).length, missingRound ? 0 : 1);
      assert.equal(toldNow(store.notices).length, 0);
      const acceptedCalls = calls.length;
      if (race !== "live") {
        // Only a live handoff shares the running adapter. The remaining recoveries have to work from disk alone.
        service.continuations.close();
        await adapter.close();
        db.close();
        db = openStore();
        ({ adapter, host } = await openRuntime());
        const recovered = (await adapter.readSession(ref)).latest_run!;
        assert.deepEqual([recovered.ref.run_id, recovered.frozen.role_id], [started.ref.run_id, ASSISTANT_REPORT_ROLE_ID]);
        assert.equal(calls.length, acceptedCalls);
      }
      const again = new AssistantStore(db);
      const restarted: AssistantService = new AssistantService(again, { personalSpace, host: async () => host,
        authority: async work => assistantRoundActions(local, work, undefined, undefined, restarted.delegation(work)) }, "user");
      try {
        const notices = () => db.prepare("SELECT work_id FROM notifications WHERE key LIKE 'task-report-%'").all().map(item => item.work_id).sort();
        if (race === "archive") await restarted.archive(first.work_id, true);
        if (speaks) {
          const sent = await restarted.send({ work_id: first.work_id, text: "MY_NEXT_661", request_id: "report-later-person" }, { project_ref: P });
          releaseModel.resolve();
          assert.equal(sent.outcome, "started");
          for (let i = 0; i < 300 && (await restarted.read(first.work_id)).work.state === "running"; i++) await new Promise(resolve => setTimeout(resolve, 20));
        }
        if (race === "empty") {
          let changed!: (id: string) => void;
          const watcher = new AssistantTaskReports({ changes: next => { changed = next; return () => {}; },
            table: async () => table(), report: read => restarted.reports.report(read, P) });
          watcher.start();
          try { changed("p"); await watcher.idle(); } finally { watcher.close(); }
          assert.deepEqual(notices(), [first.work_id], "the interrupted report's own receipt was missing");
        }
        const before = calls.length;
        assert.equal(before, acceptedCalls + Number(speaks), "recovering the accepted task never sends another report request");
        // A new result can be in the same read. Never replace the original title or tell the first story twice.
        const next: TaskReport = { project_id: "p", tasks: [{ row: ended("FOLLOWING_661"), end: "done" }, ...report.tasks] };
        assert.equal(await restarted.reports.report(next, P), "reported");
        assert.equal(await restarted.reports.report(next, P), "none");
        const original = again.rounds(first.work_id);
        assert.deepEqual(original.map(round => round.text), speaks ? ["整理周报", "MY_NEXT_661"] : ["整理周报"]);
        assert.deepEqual([original[0]!.run_id, original[0]!.written_by, original[0]!.report_only], [started.ref.run_id, "host", true]);
        assert.equal(again.get("user", first.work_id).archived, race === "archive");
        const old = await runWithLocale("ja", () => restarted.read(first.work_id));
        assert.equal(old.work.title, "整理周报");
        assert.ok(old.rounds[0]?.text.includes(ORIGIN.title));
        const second = again.list("user").find(item => item.work_id !== first.work_id)!;
        assert.deepEqual(again.rounds(second.work_id).map(round => round.text), ["任务FOLLOWING_661"]);
        assert.deepEqual(notices(), [first.work_id, second.work_id].sort());
        for (let i = 0; i < 300 && (await restarted.read(second.work_id)).work.state === "running"; i++) await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(calls.length, before + 1);
        assert.deepEqual(systems.map(system => system.split(instruction).length - 1), speaks ? [1, 0, 1] : [1, 1]);
        assert.ok(calls.every(messages => !messages.includes(instruction)), "nor does it stay in the conversation, where the person's next round would read it");
        const receipts = prompts.uses(reportKey);
        assert.equal(receipts.length, 2);
        assert.notEqual(receipts[0]!.call_id, receipts[1]!.call_id);
        assert.ok(!calls.at(-1)?.includes("整理周报"));
        assert.equal(calls.filter(messages => messages.includes("FOLLOWING_661")).length, 1);
      } finally { restarted.continuations.close(); }
      return;
    }
    if (race === "page") {
      const origin = { surface: REPORT_SURFACE, title: "CARD_PAGE_49" };
      const page = store.create({ actor_id: "user", title: "MY_CARD_TASK", scope: "p", project_ref: P, origin });
      assert.equal(await service.reports.report(report, P), "reported");
      const own = await service.read(page.work_id);
      assert.deepEqual([own.work.title, own.work.origin, own.rounds.length], [page.title, origin, 0]);
      const other = store.list("user").find(item => item.work_id !== page.work_id)!;
      assert.deepEqual(store.rounds(other.work_id).map(round => round.report_only), [true]);
      for (let i = 0; i < 300 && (await service.read(other.work_id)).work.state === "running"; i++) await new Promise(resolve => setTimeout(resolve, 20));
      assert.ok(calls.some(messages => messages.includes("整理周报")));
      assert.ok(calls.every(messages => !messages.includes(origin.title)));
      return;
    }
    if (race === "ordinary turn") {
      // The report has opened its own session but another window reaches the runtime first.
      const ready = Promise.withResolvers<string>(), resume = Promise.withResolvers<void>();
      const read = adapter.readSession.bind(adapter);
      let held = false;
      const pause = t.mock.method(adapter, "readSession", async (...args: Parameters<typeof read>) => {
        const pending = store.list("user").find(work => work.session_id === args[0].session_id);
        if (!held && pending) { held = true; ready.resolve(pending.work_id); await resume.promise; }
        return read(...args);
      });
      try {
        const earlier = service.reports.report(report, P);
        const id = await Promise.race([ready.promise, earlier.then(() => assert.fail("report never checked its own session"))]);
        await service.send({ work_id: id, text: "PERSON_RUNNING", request_id: "report-race-request" }, { project_ref: P });
        resume.resolve();
        assert.equal(await earlier, "later");
        assert.equal(store.rounds(id).length, 1);
        const current = await service.read(id);
        assert.equal(current.work.state, "running");
        assert.ok(!current.rounds.some(round => round.turns.some(turn => turn.steer)));
        releaseModel.resolve();
        assert.equal(await service.reports.report(report, P), "reported");
        assert.equal(await service.reports.report(report, P), "none");
        assert.equal(store.list("user").length, 2);
        const other = store.list("user").find(work => work.work_id !== id)!;
        assert.deepEqual(store.rounds(other.work_id).map(round => round.report_only), [true]);
        for (const work of store.list("user")) {
          for (let i = 0; i < 300 && (await service.read(work.work_id)).work.state === "running"; i++) await new Promise(resolve => setTimeout(resolve, 20));
        }
        assert.ok(calls.some(messages => messages.includes("PERSON_RUNNING")));
        assert.ok(calls.some(messages => messages.includes(SOURCE.provider_id)));
        assert.ok(!calls.some(messages => messages.includes("PERSON_RUNNING") && messages.includes(SOURCE.provider_id)));
        return;
      } finally { resume.resolve(); releaseModel.resolve(); pause.mock.restore(); }
    }
    assert.equal(await service.reports.report(report, P), "reported");
    const [work] = store.list("user");
    assert.ok(work);
    let view = await service.read(work.work_id);
    for (let i = 0; i < 300 && view.work.state !== "completed"; i++) { await new Promise(resolve => setTimeout(resolve, 20)); view = await service.read(work.work_id); }
    assert.deepEqual(store.rounds(work.work_id).map(round => [round.written_by, round.report_only]), [["host", true]], "the one round is the Host's and stored as a report");
    assert.equal(await adapter.collaboration!.lastStarted(store.get("user", work.work_id).session_id!), undefined, "RRC-01 the runtime keeps it as one nobody started, so it neither counts as going on by itself nor begins that count again");
    assert.equal(work.origin?.surface, REPORT_SURFACE);
    assert.deepEqual(systems.map(system => system.split(instruction).length - 1), [1]);
    assert.ok(systems.every(system => !system.includes("整理周报")));
    const receipt = prompts.uses(reportKey);
    assert.equal(receipt.length, 1);
    assert.ok(receipt[0]!.call_id);
    assert.equal(receipt[0]!.call_id, prompts.uses(`${ASSISTANT_PLUGIN_ID}/assistant-base`)[0]!.call_id);
    assert.equal(prompts.uses(`${ASSISTANT_PLUGIN_ID}/assistant-work`).length, 0);
    const captions = await Promise.all((["zh", "en", "ja"] as const).map(locale =>
      runWithLocale(locale, async () => (await service.read(work.work_id)).rounds[0]!.text)));
    assert.equal(new Set(captions).size, 3);
    assert.ok(captions.every(text => text.includes("整理周报") && text.includes(ORIGIN.title)));
    assert.ok(calls.some(messages => messages.includes("整理周报") && messages.includes(SOURCE.provider_id)));
    assert.ok(calls.every(messages => !messages.includes(ORIGIN.title) && !captions.some(text => messages.includes(text))));
    assert.equal(store.rounds(work.work_id)[0]?.text, "整理周报");
    const origins = await Promise.all((["zh", "en", "ja"] as const).map(locale =>
      runWithLocale(locale, async () => (await service.read(work.work_id)).work.origin!.title!)));
    assert.ok(calls.every(messages => !origins.some(title => messages.includes(title))));
    assert.equal(new Set(origins).size, 3);
  } finally { releaseModel.resolve(); service.continuations.close(); db.close(); await adapter.close(); await local.close(); releaseHeldHomeSqlite(home); await rm(home, { recursive: true, force: true }); }
});

test("a work goes on by itself as often as the person allows: what counts is what the runtime counted, not every round the Host wrote, and the person is told once it stops", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-report-rounds-")), db = openBaselineHomeSqlite(home, ASSISTANT_STORE_NAME, ASSISTANT_STORE_BASELINE), store = new AssistantStore(db);
  t.after(async () => { db.close(); await rm(home, { recursive: true, force: true }); });
  const work = projectWork(store), autoRounds = 4;
  store.preferences.set("user", "budgets", JSON.stringify({ ...store.preferences.budgets("user"), autoRounds }));
  store.addRound(work.work_id, roundOf("person"));
  // Each began at a time the person had set for this conversation: the Host wrote them, and none went on by itself.
  for (let i = 1; i <= autoRounds * 2; i++) store.addRound(work.work_id, roundOf(`at-its-time-${i}`, { written_by: "host" }));
  const wait = { wait: { wait_id: "w", state: "satisfied", by: "agent", reason: "条件已满足", conditions: [] }, continuation: { state: "eligible", auto: true, request_key: "k", taskboard_id: "g", node_id: "n" } };
  const host = { adapter: () => ({ readSession: async () => ({ latest_run: null, queued_inputs: [] }), collaboration: { read: async () => [wait] } }) };
  const service = new AssistantService(store, { personalSpace, host: async () => host as never, authority: async () => { throw new Error("not reached"); } }, "user");
  t.after(() => service.continuations.close());
  let runs = 0;
  service.dispatcher.dispatch = async (...[on, text, , , , written_by]: Parameters<typeof service.dispatcher.dispatch>) => {
    const run_id = `run-${++runs}`;
    store.addRound(on.work_id, roundOf(run_id, { text, written_by }));
    return { run_id } as never;
  };
  const goOn = (rounds_alone: number) => service.continuations.startFor({ runtime_id: "prologue", project_id: work.scope.project_id, session_id: "s-main",
    owner: { plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID }, request_key: "k", wait_id: "w", taskboard_id: "g", node_id: "n", rounds_alone });
  assert.deepEqual(await goOn(autoRounds - 1), { run: { run_id: "run-1", session_id: "s-main" } });
  assert.deepEqual([await goOn(autoRounds), runs], [{ refused: { code: "assistant.auto_round_cap" } }, 1]);
  assert.ok(toldNow(store.notices).some(({ work_id, text }) => work_id === work.work_id && "key" in text && text.key === "workbench.assistant-notice.waited-blocked"), "it went on from a wait of its own, and not from what it handed out");
});

test("RRC-03 a store written before opens as it is, at the same version: rounds with no mark keep their meaning, nothing is guessed from words", async () => {
  const home = await mkdtemp(join(tmpdir(), "molis-report-rounds-existing-"));
  // User 2026-11-19 (batch 97): no version raise and no migration. A round the Host wrote before the mark existed stays an ordinary
  // Host round, whatever its words say; only rounds started from now on carry `report_only`.
  const report = "（Molis 转告）后台任务「整理周报」已经办完：已汇总。这项任务由「示例」发起，不是从这段对话派出的。请用一两句话向用户汇报结果，需要时给出建议；这一轮只汇报，不接着做、不派新任务、不做任何改动。";
  let db = openBaselineHomeSqlite(home, ASSISTANT_STORE_NAME, ASSISTANT_STORE_BASELINE);
  let position = 0;
  const raw = (round: ReturnType<typeof roundOf>) => db.prepare("INSERT INTO assistant_rounds(work_id,run_id,position,body) VALUES (?,?,?,?)").run("w-old", round.run_id, ++position, JSON.stringify(round));
  raw(roundOf("person"));
  raw(roundOf("went-on", { written_by: "host" }));
  raw(roundOf("old-report", { written_by: "host", text: report }));
  const before = db.prepare("SELECT body FROM assistant_rounds ORDER BY position").all().map(row => String(row.body));
  db.close();
  db = openBaselineHomeSqlite(home, ASSISTANT_STORE_NAME, ASSISTANT_STORE_BASELINE);
  const store = new AssistantStore(db);
  try {
    assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, ASSISTANT_STORE_BASELINE.version, "the same version: nothing to upgrade");
    assert.deepEqual(db.prepare("SELECT body FROM assistant_rounds ORDER BY position").all().map(row => String(row.body)), before, "the rows are not rewritten");
    assert.deepEqual(store.rounds("w-old").map(round => [round.run_id, round.report_only ?? false]), [["person", false], ["went-on", false], ["old-report", false]],
      "an old round is not taken for a report by its words");
    store.addRound("w-old", roundOf("new-report", { written_by: "host", report_only: true }));
    assert.equal(store.rounds("w-old", 1)[0]?.report_only, true, "a report from now on is stored as one");
  } finally { db.close(); await rm(home, { recursive: true, force: true }); }
});

// Batch 97-2 (specs/post-anticorruption-roadmap/reference/batches/97.md): what one read of a project's table finds ended is reported in
// one round, in one conversation opened for it; a round that cannot start yet has all of it wait; each task is still told once, by its own notice.
const ended = (id: string, over: Record<string, unknown> = {}) => row({ subject: { kind: "demo_task", id }, title: `任务${id}`, ...over });

test("WRB-01 WRB-02 two tasks of one project ending together are one report; another project's are its own", async () => {
  const tables = new Map([["p", table(ended("a"), ended("b", { state: "failed" }))], ["q", table(ended("c"))]]);
  const { asked, change } = reports(tables);
  await change("p");
  await change("q");
  assert.deepEqual(asked.map(one => [one.project_id, one.tasks.map(task => [task.row.subject.id, task.end])]),
    [["p", [["a", "done"], ["b", "failed"]]], ["q", [["c", "done"]]]], "one report per project and read, never one that mixes projects");
});

test("WRB-03 a report that cannot start yet has the whole batch wait, and what ended meanwhile joins it", async () => {
  let busy = true;
  const tables = new Map([["p", table(ended("a"), ended("b"))]]);
  const { asked, change } = reports(tables, () => busy ? "later" : "reported");
  await change("p");
  tables.set("p", table(ended("a"), ended("b"), ended("c")));
  busy = false;
  await change(null);
  assert.deepEqual(asked.map(one => one.tasks.map(task => task.row.subject.id)), [["a", "b"], ["a", "b", "c"]], "nothing told while busy; then all three in one report");
  await change("p");
  assert.equal(asked.length, 2, "and each only once");
});

test("report recovery reuses the stored round and preserves the full task facts after a lost notice", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const store = new AssistantStore(db);
    const title = "原始材料".repeat(110) + "甲稿";
    const step = "进度".repeat(180) + "已批准";
    const batch: TaskReport = { project_id: "p", tasks: [{ row: ended("a", { title, step: { text: step } }), end: "done" }] };
    let runs = 0;
    const make = (on: AssistantStore) => new AssistantReportRounds({
      store: on, actorId: "user", open: opener(on), followed: async () => new Set(),
      firstRun: async () => assert.fail("the Host already saved the first round"),
      start: async (work, text, report) => {
        runs++;
        assert.equal(text, title);
        assert.deepEqual(report.map(task => [task.title, task.detail]), [[title, step]]);
        on.addRound(work.work_id, { run_id: "started", text, materials: [], context: null,
          started_at: new Date().toISOString(), written_by: "host", report_only: true, opening: { kind: "report", tasks: report } });
      },
    });
    store.notices.raise = () => { throw new Error("notice interrupted"); };
    await assert.rejects(make(store).report(batch, P), /notice interrupted/);
    const restored = new AssistantStore(db);
    const reopened = make(restored);
    const seen = restored.rounds(restored.list("user")[0]!.work_id);
    assert.equal(seen.length, 1);
    const event = seen[0]!.opening;
    assert.ok(event?.kind === "report");
    assert.deepEqual(event.tasks.map(task => [task.title, task.detail]), [[title, step]]);
    assert.equal(await reopened.report(batch, P), "noticed");
    assert.equal(await reopened.report(batch, P), "none");
    assert.equal(runs, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notifications").get()?.n, 1);
  } finally { db.close(); }
});

test("WRB-01 WRB-03 WRB-04 one round lists every result, a round that cannot start waits whole, a retry tells each task once, and another project stays apart", async () => {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  let refuse: Error | undefined;
  const started: Array<{ work: string; text: string; facts: {title:string; outcome:string; detail?:string}[] }> = [], opened: StoredWork[] = [];
  const rounds = (on: AssistantStore) => new AssistantReportRounds({ firstRun: async () => assert.fail("no session created in this fixture"), store: on, actorId: "user", open: opener(on, opened),
    start: async (work, text, facts) => { if (refuse) throw refuse; roundIn(on, work, text); started.push({ work: work.work_id, text, facts }); }, followed: async () => new Set() });
  const reportRounds = rounds(store);
  const notices = () => (db.prepare("SELECT work_id, content_json AS body FROM notifications ORDER BY arrived_at").all() as Array<{ work_id: string; body: string }>)
    .map(one => [one.work_id, [...one.body.matchAll(/任务[a-z]/gu)].at(-1)?.[0]]); // the task told, not the conversation it is in
  try {
    const both: TaskReport = { project_id: "p", tasks: [{ row: ended("a"), end: "done" }, { row: ended("b", { state: "failed", step: { text: "缺少权限" } }), end: "failed" }] };
    refuse = Object.assign(new Error("busy"), { code: "agent.session_busy" });
    assert.equal(await reportRounds.report(both, P), "later", "the round could not start: all of it waits");
    assert.deepEqual([started.length, notices().length], [0, 0], "nothing started, nobody told");
    refuse = undefined;
    assert.equal(await reportRounds.report(both, P), "reported");
    assert.deepEqual([opened.length, started.length], [1, 1], "one conversation and one round for both");
    assert.equal(started[0]!.work, opened[0]!.work_id);
    assert.deepEqual(started[0]!.facts.map(({ title, outcome }) => [title, outcome]), [["任务a","done"], ["任务b","failed"]]);
    assert.equal(started[0]!.facts[1]!.detail, "缺少权限");
    assert.deepEqual(notices(), [[opened[0]!.work_id, "任务a"], [opened[0]!.work_id, "任务b"]], "each task told once, by its own notice");
    // Retried with one already told and one new: only the new one, in a conversation of its own.
    assert.equal(await reportRounds.report({ project_id: "p", tasks: [{ row: ended("a"), end: "done" }, { row: ended("d"), end: "done" }] }, P), "reported");
    assert.equal(started.length, 2);
    assert.doesNotMatch(started[1]!.text, /任务a/u, "what was told before is not told again");
    assert.deepEqual(started[1]!.facts.map(({ title, outcome }) => [title, outcome]), [["任务d", "done"]]);
    assert.equal(await rounds(new AssistantStore(db)).report(both, P), "none", "after a restart, the same ends are not told again");
    // Another project's end is told in a conversation of that project only.
    assert.equal(await reportRounds.report({ project_id: "q", tasks: [{ row: ended("c"), end: "done" }] }, Q), "reported");
    assert.deepEqual(opened.map(work => work.project_ref.project_id), ["p", "p", "q"]);
    assert.deepEqual(started.map(one => one.work), opened.map(work => work.work_id));
    assert.deepEqual(notices().map(([work]) => work), [opened[0]!.work_id, opened[0]!.work_id, opened[1]!.work_id, opened[2]!.work_id]);
  } finally { db.close(); }
});

// Batch 97-1: whether the round under way is a report is read from its stored mark (`reports`), not from a list this process kept.
test("RRC-02 a person's words stop a round under way only when its stored mark says it reports", async () => {
  const ref = { session_id: "s" } as never;
  const run = (phase: string) => ({ latest_run: { ref: { run_id: "r1", session_id: "s" }, phase } }) as never;
  const adapter = (after: string) => {
    const calls: string[] = [];
    return { calls, control: async (_ref: unknown, control: { kind: string }) => { calls.push(control.kind); },
      observe: (_ref: unknown, listener: (view: { phase: string }) => void) => { queueMicrotask(() => listener({ phase: "stopped" })); return () => undefined; },
      readSession: async () => { calls.push("read"); return run(after); } } as never as Parameters<typeof reportTurn>[0] & { calls: string[] };
  };
  const idle = adapter("stopped");
  const ended = run("completed");
  assert.equal(await reportTurn(idle, ref, ended, () => { throw new Error("not asked"); }), ended);
  assert.deepEqual(idle.calls, [], "nothing under way: nothing stopped or read again");

  const notReport = adapter("stopped"), session = run("running");
  assert.equal(await reportTurn(notReport, ref, session, runId => { assert.equal(runId, "r1"); return false; }), session, "a round with no mark goes on: the words join it");
  assert.deepEqual(notReport.calls, []);

  const report = adapter("stopped");
  assert.deepEqual(await reportTurn(report, ref, run("running"), () => true), run("stopped"), "a marked report is stopped and the session read again");
  assert.deepEqual(report.calls, ["stop", "read"]);

  // The Host stopped between the runtime taking a look and its own mark for it: the role the runtime froze says what it is.
  const look = adapter("stopped"), frozen = { latest_run: { ref: { run_id: "r1", session_id: "s" }, phase: "running", frozen: { role_id: "assistant-look" } } } as never;
  assert.deepEqual(await reportTurn(look, ref, frozen, () => false), run("stopped"), "the person's words never join a look");

  const stuck = adapter("running");
  await assert.rejects(reportTurn(stuck, ref, run("running"), () => true), { code: "assistant.state" }, "a report that did not stop keeps the words out");
});

test("WRB-05 followed scans beyond 50 works, opens graph on demand for pre-graph work, releases failed opens/follows, ignores corrupt cards, and propagates real work-graph read failure", async () => {
  const db = new DatabaseSync(":memory:");
  const store = new AssistantStore(db);
  let failGraphRead = false;
  let failGraphOpen = false;
  let oldestWorkId = "";
  const releaseFollow = Promise.withResolvers<void>();
  let sessionSeq = 0;
  const graphNodes = new Map<string, Array<{ taskboard_id: string; node_id: string; job: { job_id: string } }>>();
  const host = {
    adapter: () => ({
      readSession: async () => ({ latest_run: null }),
      createSession: async () => ({ session_id: `session-${++sessionSeq}`, runtime_id: "prologue" }),
      collaboration: {
        boards: {
          open: async ({ session_id }: { session_id: string }) => {
            if (failGraphOpen) throw new Error("graph open failed");
            return { taskboard_id: `graph-${session_id}` };
          },
          read: async (graphId: string) => {
            if (failGraphRead) throw new Error("graph read failed");
            if (graphId === "graph-oldest") {
              return [{
                taskboard_id: "graph-oldest",
                node_id: `job.${oldestWorkId}.${AssistantReportRounds.followedKey("plugin:demo", "job-oldest")}`,
                title: "旧后台任务",
                state: "done",
                job: { action: SOURCE, job_id: "job-oldest", started_at: new Date().toISOString(), ended: "done", ended_at: new Date().toISOString() },
              }];
            }
            return graphNodes.get(graphId) ?? [];
          },
          follow: async ({ taskboard_id, key, job_id }: { taskboard_id: string; key: string; job_id: string }) => {
            if (job_id === "job-unclaimed") throw new Error("graph follow failed");
            if (job_id === "job-claimed") await releaseFollow.promise;
            const node_id = `job.${key}`;
            const list = graphNodes.get(taskboard_id) ?? [];
            if (!list.some(item => item.node_id === node_id)) list.push({ taskboard_id, node_id, job: { job_id } });
            graphNodes.set(taskboard_id, list);
            return { node_id };
          },
        },
      },
    }),
  };
  const service = new AssistantService(store, {
    personalSpace,
        host: async () => host as never,
    authority: async () => { throw new Error("not reached"); },
  }, "user");
  const started: string[] = [];
  service.dispatcher.dispatch = async (...args: Parameters<typeof service.dispatcher.dispatch>) => {
    roundIn(store, args[0], args[1]);
    started.push(args[1]);
    return {} as never;
  };
  try {
    const oldest = store.create({
      actor_id: "user",
      title: "最早对话",
      scope: "p",
      project_ref: { project_id: "p", storage_key: "memory:p" },
      origin: null,
    });
    oldestWorkId = oldest.work_id;
    store.update("user", oldest.work_id, null, { taskboard_id: "graph-oldest", archived: true });
    // Pre-graph work (no session_id or taskboard_id yet): follow opens its graph on demand and registers the job step.
    const preGraph = store.create({
      actor_id: "user",
      title: "建图前对话",
      scope: "p",
      project_ref: { project_id: "p", storage_key: "memory:p" },
      origin: null,
    });
    const bgActionView = {
      capability_id: "demo.start",
      operation: "command",
      provider: { provider_id: "plugin:demo", kind: "plugin", title: "Demo" },
      availability: { available: true },
      action: {
        title: "发起后台任务",
        background_job: {
          status: { capability_id: "demo.status" },
          id: "job_id",
          input: "id",
          state: "state",
          done: ["done"],
          failed: ["failed"],
        },
      },
    } as unknown as ActionView;
    const preGraphStep = await service.jobs.follow(preGraph, bgActionView, { job_id: "job-pregraph" });
    assert.deepEqual(preGraphStep, {
      taskboard_id: "graph-session-1",
      node_id: `job.${preGraph.work_id}.${AssistantReportRounds.followedKey("plugin:demo", "job-pregraph")}`,
    }, "pre-graph work opens its graph on demand and returns the bound step");
    const persistedPreGraph = store.get("user", preGraph.work_id);
    assert.deepEqual([persistedPreGraph.session_id, persistedPreGraph.taskboard_id], ["session-1", "graph-session-1"]);
    assert.equal(store.setting("user", `followed-jobs:${preGraph.work_id}`), null, "never writes legacy followed-jobs setting");
    // Corrupt card JSON on a historical work must never break report deduplication (followedJobKeys skips cards storage).
    db.prepare("INSERT INTO assistant_cards(card_id, work_id, revision, status, created_at, body) VALUES (?, ?, 1, 'running', ?, '{corrupt')").run(
      "card-corrupt",
      oldest.work_id,
      new Date().toISOString(),
    );
    // Create 55 more works so both oldest (archived) and preGraph fall past the default 50-work first page.
    for (let i = 0; i < 55; i++) {
      store.create({
        actor_id: "user",
        title: `对话-${i}`,
        scope: "p",
        project_ref: { project_id: "p", storage_key: "memory:p" },
        origin: null,
      });
    }
    const taskReport: TaskReport = {
      project_id: "p",
      tasks: [{ row: ended("job-oldest"), end: "done" }, { row: ended("job-pregraph"), end: "done" }],
    };
    assert.equal(await service.reports.report(taskReport, P), "none", "archived >50 work and on-demand-graph work are both found in followed");
    assert.equal(started.length, 0);

    // Same job IDs from a different provider_id are NOT owned by plugin:demo's follow-up and report normally.
    const crossProviderRow = backgroundTaskRow(
      task({ subject: { kind: "demo_task", id: "job-oldest" }, title: "跨插件同号任务" }),
      { capability_id: "other.tasks", provider_id: "plugin:other" },
      ORIGIN,
      ["demo_task"],
    )!;
    assert.equal(await service.reports.report({
      project_id: "p",
      tasks: [{ row: crossProviderRow, end: "done" }],
    }, P), "reported", "cross-provider task with same subject.id is reported");
    assert.equal(started.length, 1);

    // Unfollowed task under plugin:demo still reports normally despite the corrupt card row on the historical work.
    assert.equal(await service.reports.report({
      project_id: "p",
      tasks: [{ row: ended("job-unfollowed"), end: "done" }],
    }, P), "reported", "corrupt cards on another work do not block reporting");
    assert.equal(started.length, 2);

    // Real work-graph read error propagates instead of being swallowed inside AssistantJobs.
    failGraphRead = true;
    await assert.rejects(service.reports.report({
      project_id: "p",
      tasks: [{ row: ended("job-other"), end: "done" }],
    }, P), /graph read failed/);
    assert.equal(started.length, 2, "work-graph read error never misreports");
    failGraphRead = false;

    // A failed graph open on a graphless work leaves no followed-jobs claim: the general report still delivers it.
    const openFailedWork = store.create({
      actor_id: "user",
      title: "建图失败对话",
      scope: "p",
      project_ref: { project_id: "p", storage_key: "memory:p" },
      origin: null,
    });
    failGraphOpen = true;
    await assert.rejects(service.jobs.follow(openFailedWork, bgActionView, { job_id: "job-open-failed" }), /graph open failed/);
    failGraphOpen = false;
    assert.equal(store.get("user", openFailedWork.work_id).taskboard_id, undefined, "failed graph open persists no taskboard_id");
    assert.equal(store.setting("user", `followed-jobs:${openFailedWork.work_id}`), null, "failed graph open writes no followed-jobs claim");
    assert.equal(await service.reports.report({
      project_id: "p",
      tasks: [{ row: ended("job-open-failed"), end: "done" }],
    }, P), "reported", "failed graph open leaves the task deliverable by AssistantReportRounds");
    assert.equal(started.length, 3);

    // A failed registration left no job step. The general report is the only remaining delivery path.
    const otherWork = store.create({
      actor_id: "user",
      title: "已有图对话",
      scope: "p",
      project_ref: { project_id: "p", storage_key: "memory:p" },
      origin: null,
    });
    const withGraph = store.update("user", otherWork.work_id, null, { taskboard_id: "graph-other" });
    await assert.rejects(service.jobs.follow(withGraph, bgActionView, { job_id: "job-unclaimed" }), /graph follow failed/);
    assert.equal(await service.reports.report({
      project_id: "p",
      tasks: [{ row: ended("job-unclaimed"), end: "done" }],
    }, P), "reported", "a rejected graph registration cannot claim the task");
    assert.equal(started.length, 4);

    // A completion can arrive while the graph is still opening & registering the follow on a graphless work.
    const racingWork = store.create({
      actor_id: "user",
      title: "并发建图注册",
      scope: "p",
      project_ref: { project_id: "p", storage_key: "memory:p" },
      origin: null,
    });
    const registration = service.jobs.follow(racingWork, bgActionView, { job_id: "job-claimed" });
    const duringRegistration = service.reports.report({
      project_id: "p",
      tasks: [{ row: ended("job-claimed"), end: "done" }],
    }, P);
    await new Promise<void>(resolve => setImmediate(resolve));
    releaseFollow.resolve();
    const claimedStep = await registration;
    assert.ok(claimedStep?.taskboard_id && claimedStep?.node_id);
    assert.equal(await duringRegistration, "none", "a successfully registered job on an on-demand graph returns to its own work");
    assert.equal(started.length, 4);
  } finally {
    service.close();
    service.continuations.close();
    db.close();
  }
});

test("WRB-06 transient failures retry via pending, each project read stays together, permanent refusals still raise notice, and executorDispatch rejects report_only", async () => {
  // 1. AssistantTaskReports retries after transient #lookAt failure and keeps a single read together.
  let listener: ((projectId: string | null) => void) | undefined;
  let failTableOnce = true;
  const many = Array.from({ length: 25 }, (_, i) => ended(`batch-${i}`));
  const seenBatches: number[] = [];
  const watcher = new AssistantTaskReports({
    table: async () => {
      if (failTableOnce) {
        failTableOnce = false;
        throw new Error("temporary table error");
      }
      return table(...many);
    },
    changes: next => {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
    report: async batch => {
      seenBatches.push(batch.tasks.length);
      return "reported";
    },
  });
  watcher.start();
  listener?.("p");
  await watcher.idle();
  assert.deepEqual(seenBatches, [], "transient table error deferred project to pending");
  // Next store change retries the pending project and sends all tasks from that read.
  listener?.(null);
  await watcher.idle();
  assert.deepEqual(seenBatches, [25], "one project read starts one round");
  // The next store change must not duplicate that round.
  listener?.(null);
  await watcher.idle();
  assert.deepEqual(seenBatches, [25], "a repeated read is silent");
  watcher.close();

  // 2. AssistantReportRounds propagates transient start errors without writing notices, while permanent refusals still raise notices.
  const db = new DatabaseSync(":memory:");
  const store = new AssistantStore(db);
  let startError: Error | undefined;
  const startedTexts: string[] = [];
  const rounds = new AssistantReportRounds({ firstRun: async () => assert.fail("no session created in this fixture"),
    store,
    actorId: "user",
    open: opener(store),
    start: async (_work, text) => {
      if (startError) throw startError;
      startedTexts.push(text);
    },
    followed: async () => new Set(),
  });
  const countNotices = () => (db.prepare("SELECT COUNT(*) AS n FROM notifications").get() as { n: number }).n;
  try {
    const transientReport: TaskReport = { project_id: "p", tasks: [{ row: ended("transient"), end: "done" }] };
    startError = new Error("transient storage error");
    await assert.rejects(rounds.report(transientReport, P), /transient storage error/);
    assert.equal(countNotices(), 0, "transient error must not write notice receipts");

    startError = undefined;
    assert.equal(await rounds.report(transientReport, P), "reported");
    assert.equal(startedTexts.length, 1);
    assert.equal(countNotices(), 1);

    const noModelReport: TaskReport = { project_id: "p", tasks: [{ row: ended("nomodel"), end: "failed" }] };
    startError = Object.assign(new Error("no model"), { code: "agent.model_not_configured" });
    assert.equal(await rounds.report(noModelReport, P), "noticed", "permanent refusal returns noticed rather than reported");
    assert.equal(countNotices(), 2, "permanent model refusal still raises one notice");

    // 3. executorDispatch explicitly rejects report_only rounds.
    const host = { adapter: () => ({ readSession: async () => ({ latest_run: null }) }) };
    const service = new AssistantService(store, {
      personalSpace,
            host: async () => host as never,
      authority: async () => { throw new Error("not reached"); },
    }, "user");
    const pluginWork = store.create({
      actor_id: "user",
      title: "插件工作",
      scope: "p",
      project_ref: { project_id: "p", storage_key: "memory:p" },
      origin: null,
      executor: { kind: "plugin", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", title: "Coding", session_id: null },
    });
    await assert.rejects(
      service.dispatcher.executorDispatch(pluginWork, "report", [], null, "host", undefined, { byHost: true, report_only: true }),
      { code: "assistant.unsupported" },
    );
    service.continuations.close();
  } finally {
    db.close();
  }
});

test("WRB-07 notice-only overflow batches drain all 25 notices without stalling, transient failures self-retry via backoff timer, and close cancels pending timers", async () => {
  // 1. 25 ended tasks + agent.model_not_configured: all 25 notices are emitted together without stalling in #pending.
  const db = new DatabaseSync(":memory:");
  const store = new AssistantStore(db);
  try {
    const rounds = new AssistantReportRounds({ firstRun: async () => assert.fail("no session created in this fixture"),
      store,
      actorId: "user",
      open: opener(store),
      start: async () => { throw Object.assign(new Error("no model"), { code: "agent.model_not_configured" }); },
      followed: async () => new Set(),
    });
    const twentyFive = Array.from({ length: 25 }, (_, i) => ended(`notice-only-${i}`));
    let listener: ((projectId: string | null) => void) | undefined;
    const answers: Array<{ size: number; answer: string }> = [];
    const noticeWatcher = new AssistantTaskReports({
      table: async () => table(...twentyFive),
      changes: next => { listener = next; return () => { listener = undefined; }; },
      report: async batch => {
        const answer = await rounds.report(batch, P);
        answers.push({ size: batch.tasks.length, answer });
        return answer;
      },
      lookMs: 5,
    });
    noticeWatcher.start();
    listener?.("p");
    await noticeWatcher.idle();
    noticeWatcher.close();
    assert.deepEqual(answers, [{ size: 25, answer: "noticed" }], "no second report is needed");
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM notifications").get() as { n: number }).n, 25, "all 25 notices raised");
  } finally {
    db.close();
  }

  // 2. Transient failure self-drives retry via backoff timer without any external listener(null) trigger.
  {
    let listener: ((projectId: string | null) => void) | undefined;
    let attempts = 0;
    let resolveReported: (() => void) | undefined;
    const reportedPromise = new Promise<void>(resolve => { resolveReported = resolve; });
    const reportedIds: string[] = [];
    const retryWatcher = new AssistantTaskReports({
      table: async () => {
        attempts += 1;
        if (attempts <= 8) throw new Error("transient storage hiccup");
        return table(ended("auto-retried"));
      },
      changes: next => { listener = next; return () => { listener = undefined; }; },
      report: async batch => {
        reportedIds.push(...batch.tasks.map(t => t.row.subject.id));
        resolveReported?.();
        return "reported";
      },
      lookMs: 5,
      retryDelayMs: 1,
    });
    retryWatcher.start();
    listener?.("p");
    await retryWatcher.idle();
    assert.deepEqual([attempts, reportedIds], [1, []], "first attempt fails transiently");
    await reportedPromise;
    await retryWatcher.idle();
    retryWatcher.close();
    assert.deepEqual([attempts, reportedIds], [9, ["auto-retried"]], "backoff timer retries automatically and finishes reporting");
  }

  // 3. close() clears any scheduled retry timer cleanly so no further read fires after close.
  {
    let listener: ((projectId: string | null) => void) | undefined;
    let attempts = 0;
    const closeWatcher = new AssistantTaskReports({
      table: async () => {
        attempts += 1;
        throw new Error("always failing");
      },
      changes: next => { listener = next; return () => { listener = undefined; }; },
      report: async () => "reported",
      lookMs: 5,
      retryDelayMs: 25,
    });
    closeWatcher.start();
    listener?.("p");
    await closeWatcher.idle();
    assert.equal(attempts, 1);
    closeWatcher.close();
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(attempts, 1, "closed watcher cancels its retry timer and does not fire again");
  }
});

test("WRB-08 a report that cannot start leaves its conversation as it was and the next try goes on in it: a permanent refusal is told by notice only, opening the task's own place; nothing is deleted, and after a restart the same one is used", async () => {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db), opened: StoredWork[] = [];
  const refuse = Object.assign(new Error("no model"), { code: "agent.model_not_configured" });
  let starts: string[] = [];
  const rounds = (start: (work: StoredWork) => Promise<void>) => new AssistantReportRounds({ firstRun: async () => assert.fail("no session created in this fixture"), store, actorId: "user", open: opener(store, opened), start, followed: async () => new Set() });
  try {
    const open = { kind: "item" as const, surface: "demo", id: "t1", title: "整理周报", label: "打开" };
    assert.equal(await rounds(async () => { throw refuse; }).report({ project_id: "p", tasks: [{ row: row({ open }), end: "done" }] }, P), "noticed");
    assert.equal(opened.length, 1);
    assert.deepEqual(store.list("user").map(work => [work.work_id, store.rounds(work.work_id).length]), [[opened[0]!.work_id, 0]], "the conversation stays, nothing deleted");
    const [notice] = db.prepare("SELECT work_id, content_json AS body FROM notifications").all() as Array<{ work_id: string | null; body: string }>;
    const told = JSON.parse(notice!.body);
    assert.deepEqual([notice!.work_id, "work_id" in told, told.open], [null, false, { surface: "demo", id: "t1", title: "整理周报", project_id: "p" }],
      "told once by notice, about no conversation (no work_id at all), opening the task's own place");

    // After a restart the next report goes on in that same conversation, under what it reports now; a report conversation with a round,
    // the person's own empty conversation and another project's are not used.
    const spoken = await opener(store)(P, "已经汇报过的");
    store.addRound(spoken.work_id, { run_id: "r1", text: "t", materials: [], context: null, started_at: new Date().toISOString(), written_by: "host", report_only: true });
    store.create({ actor_id: "user", title: "我自己的空对话", scope: "p", project_ref: P, origin: null });
    const elsewhere = await opener(store)(Q, "别的项目的汇报");
    starts = [];
    assert.equal(await rounds(async work => { starts.push(work.work_id); }).report({ project_id: "p", tasks: [{ row: row({ title: "核对发票", subject: { kind: "demo_task", id: "t2" } }), end: "done" }] }, P), "reported");
    assert.deepEqual(starts, [opened[0]!.work_id]);
    assert.equal(opened.length, 1, "no other conversation opened");
    assert.equal(store.get("user", opened[0]!.work_id).title, "核对发票");
    assert.equal(store.rounds(elsewhere.work_id).length, 0);
  } finally { db.close(); }
});

test("WRB-08 a report's round starts only in a conversation opened for it with no round yet: one someone has spoken in since is refused before anything is asked", async () => {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  const service = new AssistantService(store, { personalSpace, host: async () => { throw new Error("asked the Host"); }, authority: async () => { throw new Error("asked the Host"); } }, "user");
  const report = (work: StoredWork) => service.dispatcher.dispatch(work, "report", [], null, "host", undefined, undefined, undefined, { byHost: true, report_only: true });
  try {
    const spoken = store.update("user", (await opener(store)(P, "整理周报")).work_id, null, { session_id: "s-person" });
    store.addRound(spoken.work_id, { run_id: "r-person", text: "我先问一句", materials: [], context: null, started_at: new Date().toISOString() });
    await assert.rejects(report(spoken), { code: "assistant.state" });
    // One whose earlier try made its session but started no round is still the report's own: it goes on to ask the Host.
    const waiting = store.update("user", (await opener(store)(P, "核对发票")).work_id, null, { session_id: "s-earlier-try" });
    await assert.rejects(report(waiting), /asked the Host/u);
  } finally { service.continuations.close(); db.close(); }
});

test("P1-05 action cards on graphless works open a work graph on demand, bind job_step, settle on completion without duplicate general reports, reuse taskboard_id on first conversation round, and release claims on failure or C-09", { timeout: 90_000 }, async t => {
  installHostUiText();
  const home = await mkdtemp(join(tmpdir(), "molis-p1-05-card-graph-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const prompts = homePrompts(home);
  const modelCalls: string[] = [];
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    modelCalls.push(JSON.stringify(body.messages));
    return reply(undefined, "已收到后台任务结果。");
  }));
  const jobStates = new Map<string, string>();
  let nextJob = 0;
  const startDef: ActionDefinition = {
    capability_id: "demo.start",
    operation: "command",
    action: {
      title: "发起后台任务",
      description: "Start a background job",
      kind: "operation",
      effect: "local_write",
      scope: "project",
      audiences: ["agent", "user"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object", properties: {} },
      output_schema: { type: "object", properties: { job_id: { type: "string" } }, required: ["job_id"] },
      background_job: {
        status: { capability_id: "demo.status" },
        id: "job_id",
        input: "id",
        state: "state",
        done: ["done"],
        failed: ["failed"],
      },
    },
  };
  const statusDef: ActionDefinition = {
    capability_id: "demo.status",
    operation: "query",
    action: {
      title: "查询后台任务状态",
      description: "Read background job status",
      kind: "query",
      effect: "read",
      scope: "project",
      audiences: ["agent", "user"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      output_schema: { type: "object", properties: { state: { type: "string" } }, required: ["state"] },
    },
  };
  local.actionRegistry(P).registerProvider({
    provider: { provider_id: "plugin:demo", kind: "plugin", title: "示例" },
    definitions: [startDef, statusDef],
    handlers: [
      { ...startDef, handle: () => { const id = `job-${++nextJob}`; jobStates.set(id, "running"); return { job_id: id }; } },
      { ...statusDef, handle: (_context, input) => ({ state: jobStates.get(String((input as { id?: unknown })?.id ?? "")) ?? "running" }) },
    ],
  });

  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const host = new AgentHost({ prompts, reviews: queue });
  let service!: AssistantService;
  const adapter = await createPrologueNodeAdapter({
    permissions: queue.permissions,
    boardPermission: sameProjectBoards,
    app: { appId: "io.molis.work.p1-05-card-graph", appVersion: "1.0.0" },
    storageRoot: join(home, "sdk"),
    reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only",
    checks: { workAuthority: at => service.jobs.authority(at) },
  });
  host.register(adapter);
  const boards = adapter.collaboration!.boards!;
  const origFollow = boards.follow.bind(boards);
  const origOpen = boards.open.bind(boards);
  let failOpen = false;
  let failFollow = false;
  boards.open = async input => {
    if (failOpen) throw new Error("forced board open failure");
    return origOpen(input);
  };
  boards.follow = async input => {
    if (failFollow) throw new Error("forced board follow failure");
    return origFollow({ ...input, every: { first_ms: 1000, max_ms: 1000 } });
  };

  const db = openBaselineHomeSqlite(home, ASSISTANT_STORE_NAME, ASSISTANT_STORE_BASELINE);
  const store = new AssistantStore(db);
  service = new AssistantService(store, {
    personalSpace,
        host: async () => host,
    projectTitle: async () => "项目",
    authority: async (work, origin) => assistantRoundActions(
      local,
      work,
      undefined,
      (view, input, output) => service.outcomes.recordResult(work, view, input, output, origin?.source !== "card"),
      service.delegation(work),
    ),
    scopeActions: async (_work, decision) => ({
      discover: async () => local.actionClient(P).discover({ actor_id: "user", project_id: P.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }),
      invoke: async (action, input) => {
        await decision?.beforeEffect();
        decision?.assertCurrent();
        return local.actionClient(P).invoke({ actor_id: "user", project_id: P.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], signal: decision?.signal }, action, input);
      },
    }),
  }, "user");

  const waitUntil = async <T>(probe: () => Promise<T | undefined>, label: string): Promise<T> => {
    for (let i = 0; i < 400; i++) {
      const value = await probe();
      if (value !== undefined) return value;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(`timed out waiting for ${label}`);
  };

  try {
    // 1. Page action card (`offerFromPage`) creates a graphless work (`!session_id && !taskboard_id`), then runs a background_job action.
    const placed = await service.offers.offerFromPage({
      message_id: "p105-page-card-0001",
      source: { surface: "demo", title: "示例" },
      card: { title: "启动后台任务", summary: "执行后台任务", reference: { capability_id: "demo.start", provider_id: "plugin:demo" }, input: {} },
    }, { project_ref: P });
    const beforeRun = store.get("user", placed.work_id);
    assert.deepEqual([beforeRun.session_id, beforeRun.taskboard_id], [null, undefined], "offerFromPage work starts without session or graph");

    // Every visible handoff to the background must already point to the step that will settle the card.
    const handoffs: unknown[] = [];
    const stop = store.onChange(workId => {
      if (workId !== placed.work_id) return;
      const current = store.card(workId, placed.card.card_id);
      if ("started_work" in current && current.started_work) handoffs.push(current.job_step);
    });
    const ran = await service.offers.runCard(placed.work_id, placed.card.card_id, { revision: placed.card.revision });
    stop();
    assert.equal(ran.status, "running", "card stays running while following its background job");
    const afterRunWork = store.get("user", placed.work_id);
    assert.ok(afterRunWork.session_id, "follow created and persisted the work session");
    assert.ok(afterRunWork.taskboard_id, "follow opened and persisted the work taskboard_id");
    assert.equal(store.setting("user", `followed-jobs:${placed.work_id}`), null, "no legacy followed-jobs setting written");
    const expectedNodeId = `job.${placed.work_id}.${AssistantReportRounds.followedKey("plugin:demo", "job-1")}`;
    const storedCard = store.card(placed.work_id, ran.card_id);
    assert.deepEqual(storedCard.job_step, { taskboard_id: afterRunWork.taskboard_id, node_id: expectedNodeId }, "card bound job_step to the new graph node");
    assert.deepEqual(handoffs, [storedCard.job_step], "no durable running state without a link, even across a restart");
    const runningView = await service.read(placed.work_id);
    assert.deepEqual(runningView.jobs?.map(job => [job.job_id, job.node_id, job.state, job.card_id]), [["job-1", expectedNodeId, "running", ran.card_id]]);

    // Finish job-1 -> original card settles via onJobEnded, job notice is raised, and AssistantReportRounds does NOT duplicate-report.
    jobStates.set("job-1", "done");
    const settledCard = await waitUntil(async () => {
      const card = (await service.read(placed.work_id)).cards.find(one => one.card_id === ran.card_id);
      return card && card.status !== "running" ? card : undefined;
    }, "page card settlement");
    assert.equal(settledCard.status, "done");
    assert.ok(toldNow(store.notices).some(notice => notice.work_id === placed.work_id && notice.channel_id === "done"), "job completion notice raised for the card work");
    assert.equal(await service.reports.report({ project_id: "p", tasks: [{ row: ended("job-1"), end: "done" }] }, P), "none", "already followed by card work: no duplicate general report");

    // 2. Starting the first conversation round on that work reuses the exact same session_id and taskboard_id without dropping the card's job node.
    const sent = await service.send({ work_id: placed.work_id, text: "基于刚才的后台任务结果继续", request_id: "p105-first-round-0001" }, { project_ref: P });
    assert.equal(sent.outcome, "started");
    await waitUntil(async () => {
      const view = await service.read(placed.work_id);
      return view.rounds.length === 1 && view.work.state === "completed" ? view : undefined;
    }, "first conversation round completion");
    const afterRoundWork = store.get("user", placed.work_id);
    assert.equal(afterRoundWork.session_id, afterRunWork.session_id, "first round reuses the card-opened session");
    assert.equal(afterRoundWork.taskboard_id, afterRunWork.taskboard_id, "first round reuses the card-opened taskboard_id");
    const boardNodes = await boards.read(afterRoundWork.taskboard_id!);
    assert.ok(boardNodes.some(node => node.node_id === expectedNodeId && node.job?.job_id === "job-1"), "card job step remains intact on the reused board");
    assert.ok(modelCalls.some(body => body.includes("job-1") && body.includes("done")), "first conversation round receives the card job outcome");

    // 3. Host-placed person card (`placeForPerson`) on a graphless work also binds job_step and settles on failure without duplicate report.
    const personPlaced = await service.offers.placeForPerson({
      key: "p105-person-card",
      work_title: "宿主建议卡",
      scope: P.project_id,
      source: { surface: "demo", title: "示例" },
      card: { title: "以本人执行后台任务", summary: "测试本人卡后台任务", reference: { capability_id: "demo.start", provider_id: "plugin:demo" }, input: {} },
    }, { project_ref: P });
    assert.equal(store.get("user", personPlaced.work_id).taskboard_id, undefined);
    const personRan = await service.offers.runCard(personPlaced.work_id, personPlaced.card.card_id, { revision: personPlaced.card.revision });
    assert.equal(personRan.status, "running");
    const personWork = store.get("user", personPlaced.work_id);
    assert.ok(personWork.taskboard_id);
    assert.equal(store.card(personPlaced.work_id, personRan.card_id).job_step?.taskboard_id, personWork.taskboard_id);
    jobStates.set("job-2", "failed");
    const settledPersonCard = await waitUntil(async () => {
      const card = (await service.read(personPlaced.work_id)).cards.find(one => one.card_id === personRan.card_id);
      return card && card.status !== "running" ? card : undefined;
    }, "person card settlement");
    assert.equal(settledPersonCard.status, "failed");
    assert.equal(await service.reports.report({ project_id: "p", tasks: [{ row: ended("job-2", { state: "failed" }), end: "failed" }] }, P), "none");

    // 4. Failure negative examples: if graph open or graphs.follow throws, nothing is claimed in followed-jobs and AssistantReportRounds still reports!
    for (const mode of ["open", "follow"] as const) {
      const cardPlaced = await service.offers.offerFromPage({
        message_id: `p105-fail-${mode}-0001`,
        source: { surface: "demo", title: "示例" },
        card: { title: `失败场景-${mode}`, summary: "验证失败不占坑", reference: { capability_id: "demo.start", provider_id: "plugin:demo" }, input: {} },
      }, { project_ref: P });
      if (mode === "open") failOpen = true; else failFollow = true;
      const failedRan = await service.offers.runCard(cardPlaced.work_id, cardPlaced.card.card_id, { revision: cardPlaced.card.revision });
      failOpen = false;
      failFollow = false;
      const jobId = `job-${nextJob}`;
      assert.equal(failedRan.status, "unknown", `when boards.${mode} fails, no completion has been observed`);
      assert.deepEqual(failedRan.outcome, { owner: "workbench", key: "common.action-card.unknown" });
      const launched = nextJob;
      const again = await service.offers.runCard(cardPlaced.work_id, failedRan.card_id, { revision: failedRan.revision });
      assert.equal(again.status, "unknown");
      assert.equal(nextJob, launched, "the original task may be running and cannot be started again");
      assert.equal(store.card(cardPlaced.work_id, failedRan.card_id).job_step, undefined);
      assert.equal(store.setting("user", `followed-jobs:${cardPlaced.work_id}`), null, `boards.${mode} failure never claims followed-jobs`);
      if (mode === "open") assert.equal(store.get("user", cardPlaced.work_id).taskboard_id, undefined);
      assert.equal(await service.reports.report({ project_id: "p", tasks: [{ row: ended(jobId), end: "done" }] }, P), "reported",
        `boards.${mode} failure leaves ${jobId} deliverable by AssistantReportRounds (no silent dual-channel loss)`);
      const reportWork = store.list("user").find(one => one.title === `任务${jobId}`);
      assert.ok(reportWork, `general report conversation opened for ${jobId}`);
      await waitUntil(async () => (await service.read(reportWork.work_id)).work.state === "completed" ? true : undefined, `report round for ${jobId}`);
    }

    // 5. C-09: archived work or closed service writes no session/graph/claim.
    const bgView: ActionView = { capability_id: startDef.capability_id, operation: "command", action: startDef.action!, provider: { provider_id: "plugin:demo", kind: "plugin", title: "示例" }, availability: { available: true } };
    const archivedWork = store.update("user", store.create({ actor_id: "user", title: "已归档", scope: "p", project_ref: P, origin: null }).work_id, null, { archived: true });
    assert.equal(await service.jobs.follow(archivedWork, bgView, { job_id: "job-archived" }), null);
    assert.deepEqual([store.get("user", archivedWork.work_id).session_id, store.get("user", archivedWork.work_id).taskboard_id], [null, undefined]);

    const openWork = store.create({ actor_id: "user", title: "关闭后", scope: "p", project_ref: P, origin: null });
    service.close();
    assert.equal(await service.jobs.follow(openWork, bgView, { job_id: "job-after-close" }), null);
    assert.deepEqual([store.get("user", openWork.work_id).session_id, store.get("user", openWork.work_id).taskboard_id], [null, undefined]);
  } finally {
    service.close();
    service.continuations.close();
    db.close();
    await adapter.close();
    await local.close();
    releaseHeldHomeSqlite(home);
    await rm(home, { recursive: true, force: true });
  }
});
