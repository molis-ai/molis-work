import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { backgroundTaskRow, backgroundTaskRows, readBackgroundTasks } from "@molis-ai/molis-work-service-mainline";
import { ActionError, bindActionClient, defineBackgroundTasksAction, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { MAINLINE_CONTROL_PERMISSION, MAINLINE_PROVIDER_ID, MAINLINE_READ_PERMISSION, mainlineActions, type BackgroundTaskDecideRequest, type BackgroundTaskRow, type BackgroundTasksReadResult, type WaitingReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { waitingMark, workLineWindow } from "@molis-ai/molis-work-contracts/services/work-line";
import type { AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import { BACKGROUND_PLUGIN_ID, backgroundPlugin, backgroundRig } from "./fixtures/home-background-plugin.js";
import { deferred } from "./fixtures/home-runtime.js";
import { reviewDocuments } from "./fixtures/agent-review-row.js";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { startProjectPlugins } from "./fixtures/plugin-callers.js";
import { openTestHome } from "./fixtures/test-home.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

/*
 * The mainline service's task table (specs/work-line §6, WLN-39): `background.tasks.read@1` lists what every task provider of the
 * caller's project says, through the caller's own client; `background.tasks.command@1` runs a row's command only after asking the
 * provider again, and only the person may ask. The fixture plugin stands for an installed plugin the Host has never heard of.
 */

const SOURCE = { surface: BACKGROUND_PLUGIN_ID, title: "示例", icon: "list" };
const stopCommand = (job: string) => ({ role: "stop", action: { capability_id: "homebg.stop" }, input: { job }, summary: `停止 ${job}` });
const task = (id: string, extra: Record<string, unknown> = {}, commands: unknown[] = [stopCommand(id)]) => ({ subject: { kind: "homebg_task", id }, title: `任务 ${id}`, state: "running", details: [], waiting: false,
  updated_at: "2026-11-14T08:00:00.000Z", executor: { kind: "plugin", label: "示例" }, serves: [], scope: "project", commands, decisions: [], open: null, ...extra });
const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;
const person = (projectId: string, permissions: readonly string[] = [MAINLINE_READ_PERMISSION, MAINLINE_CONTROL_PERMISSION, "homebg:read"], change: Partial<ActionCallContext> = {}): ActionCallContext =>
  ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: projectId, permissions: [...permissions], ...change });

test("SUP-09 a task waiting on more than ten held reviews keeps every one of them on its row", () => {
  const ids = Array.from({ length: 12 }, (_, index) => `review-${index + 1}`);
  const row = backgroundTaskRow(task("held", { waiting: true, state: "approval", held_reviews: { session_id: "s-1", ids } }),
    { capability_id: "homebg.tasks", provider_id: "plugin:homebg" }, SOURCE, ["homebg_task"]);
  assert.deepEqual(row?.held_reviews, { session_id: "s-1", ids }, "none is dropped and the row is not hidden for having more than ten");
});

test("SUP-09 the task table keeps every decision, change and detail in the provider’s own words", () => {
  const words = "Full proposal and explanation. ".repeat(80);
  const details = Array.from({ length: 12 }, (_, i) => ({ text: `${i}. ${words}` }));
  const serves = Array.from({ length: 24 }, (_, i) => ({ kind: "note", id: `note-${i}` }));
  const changes = serves.map(subject => ({ label: words, value: subject.id + words }));
  const decisions = details.map((detail, i) => ({ id: `proposal-${i}`, ask: detail.text, why: words, changes, answers: [] }));
  const command = { ...stopCommand("held"), summary: words };
  const executor = { kind: "plugin", label: words };
  const open = { kind: "item", surface: BACKGROUND_PLUGIN_ID, id: "held", title: words, label: words };
  const report = { title: words, step: details[0], details, waiting: true, serves, decisions, executor, open };
  const origin = { ...SOURCE, title: words };
  const source = { capability_id: "homebg.tasks", provider_id: "plugin:homebg" };
  const rows = backgroundTaskRows({ source: origin, tasks: [task("held", report, [command])] }, source, ["homebg_task"]);
  assert.ok(rows);
  const expectedCommand = { ...command, action: { ...command.action, provider_id: source.provider_id } };
  assert.deepEqual(rows, [{ ...task("held", report, [expectedCommand]), source, origin,
    id: JSON.stringify([source.provider_id, source.capability_id, "homebg_task", "held"]) }]);
});

test("MLN-33 whose row stands for another plugin's is the platform's to say: a plugin that says it is not heard, and its row stays", async () => {
  const carried_in = { kind: "coding_session", id: "s-1", plugin_id: "coder" };
  const client = (kind: string): ActionClient => ({ discover: async () => [{ ...defineBackgroundTasksAction("one.tasks", ["homebg_task"], "Tasks", ["homebg:read"]), provider: { provider_id: "one", title: "One", kind }, availability: { available: true } }],
    invoke: async () => ({ source: SOURCE, tasks: [task("job", { waiting: true, state: "approval", carried_in })] }) }) as never;
  const said = async (kind: string) => { const { tasks, issues } = await readBackgroundTasks(person("p1"), client(kind)); return [tasks.map(row => [row.subject.id, row.carried_in]), issues]; };
  assert.deepEqual(await said("system"), [[["job", carried_in]], []]);
  assert.deepEqual(await said("plugin"), [[["job", undefined]], []]);
});

test("D8 readBackgroundTasks does not cut off a slow healthy provider at 2s and still propagates caller AbortSignal", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const slowDef = defineBackgroundTasksAction("slow.tasks", ["homebg_task"], "Slow tasks", ["homebg:read"]);
  const slowView = {
    ...slowDef,
    provider: { provider_id: "plugin:slow", title: "Slow", kind: "plugin" },
    availability: { available: true },
  } as never;
  const client: ActionClient = {
    discover: async () => [slowView],
    invoke: async (ctx: ActionCallContext) => {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 10_000);
        ctx.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(ctx.signal!.reason); }, { once: true });
      });
      return { source: SOURCE, tasks: [task("slow-job")] };
    },
  } as never;
  const pending = readBackgroundTasks(person("p1"), client);
  await Promise.resolve(); await Promise.resolve();
  t.mock.timers.tick(10_000);
  const result = await pending;
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.tasks.map(row => row.subject.id), ["slow-job"]);

  const cancel = new AbortController();
  const aborted = readBackgroundTasks(person("p1", undefined, { signal: cancel.signal }), client);
  await Promise.resolve(); await Promise.resolve();
  cancel.abort(new Error("mainline cancelled"));
  await assert.rejects(aborted, /mainline cancelled/);
});

test("S-49 WLHR-01 WLHR-02: only the page gets the original proposal and only the current task can answer it outside the quiet period", { timeout: 90_000 }, async t => {
  const ids = ["owned", "other-project", "other-plugin", "other-install", "other-session", "cancelled"];
  let reportedIds = ids;
  let session = "original-session", substitute = false;
  const plugin = backgroundPlugin(() => ({ source: SOURCE, tasks: [task("held", { waiting: true, state: "approval",
    ...(substitute ? { decisions: [{ id: "owned", ask: "Another question", changes: [], answers: [
      { role: "approve", action: { capability_id: "homebg.answer" }, input: { job: "held", verdict: "approve" }, summary: "" },
    ] }] } : { held_reviews: { session_id: session, ids: reportedIds, ask: "Invented proposal" } }) }, [])] }));
  const home = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [plugin.definition] } } });
  const project = await home.createProject("Review ownership"), other = await home.createProject("Other project");
  await startProjectPlugins(home.host, project.reference);
  const me = person(project.project_id), client: ActionClient = home.host.actionClient(project.reference);
  const view = (await client.discover(me)).find(row => row.capability_id === "homebg.tasks");
  assert.ok(view?.provider.plugin_id && view.provider.plugin_install_id);
  const agents = home.host.ensureAgentService(home.home, () => { throw new Error("The served Home owns the Agent service"); });
  await agents.ready;
  const queue: AgentReviewQueue = agents.agentHost.reviews;
  const owner = { kind: "agent-review" as const, project_id: project.project_id, plugin_id: view.provider.plugin_id, install_id: view.provider.plugin_install_id };
  const cases = [
    ["owned", owner, session],
    ["other-project", { ...owner, project_id: other.project_id }, session],
    ["other-plugin", { ...owner, plugin_id: "ec816a07-64a6-4a90-a5d1-0df59fc85458" }, session],
    ["other-install", { ...owner, install_id: "uninstalled" }, session],
    ["other-session", owner, "other-agent-session"],
    ["cancelled", owner, session],
  ] as const;
  let beforeCommit: { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> } | undefined;
  t.after(() => beforeCommit?.release.resolve());
  const delivered: string[] = [];
  for (const [id, reviewOwner, session_id] of cases) {
    queue.request({ review_id: id, reference: { owner: reviewOwner, id, version: "proposal-1" }, project_id: reviewOwner.project_id, plugin_id: reviewOwner.plugin_id,
      kind: "text-edit", run: { session_id, run_id: "test-run" }, requested_at: new Date().toISOString(),
      document: { kind: "text-edit", target_path: `${id}.md`, exists: true, before_text: "old", after_text: "review content from the queue" } });
    queue.registerDecisionHandler(id, async (_input, commit) => {
      if (id === "owned" && beforeCommit) { beforeCommit.entered.resolve(); await beforeCommit.release.promise; }
      const receipt = await commit();
      reportedIds = reportedIds.filter(item => item !== id);
      await commit.effect(async () => { delivered.push(id); });
      return receipt;
    });
  }
  queue.cancel("cancelled", { code: "actions.cancelled", text_key: "common.workspaces.cancelled" });
  const projectRoute = `/projects/${project.project_id}`, route = projectRoute + "/api/mainline/tasks";
  const attention = projectRoute + "/api/attention";
  const summary = await home.web.get<{ tasks: BackgroundTasksReadResult }>(attention);
  assert.deepEqual(summary.tasks.tasks.find(task => task.subject.id === "held")?.decisions, [], "an unauthenticated read only gets the task summary");
  const read = await fetch(home.origin + attention, { headers: { "x-molis-work-control-token": home.controlToken } });
  assert.equal(read.status, 200);
  const { tasks: table }: { tasks: BackgroundTasksReadResult } = await read.json();
  const row = table.tasks.find(row => row.subject.id === "held");
  assert.ok(row);
  assert.deepEqual(row.decisions.map(decision => decision.id), ["owned"]);
  assert.match(JSON.stringify(row), /review content from the queue/);
  assert.doesNotMatch(JSON.stringify(row), /other-(?:project|plugin|install|session)\.md|Invented proposal|held_reviews/);
  const assistant = person(project.project_id, [], { audience: "agent", principal: { kind: "assistant" }, skill_round: { consumer: "assistant", named: [] } });
  const copy = await client.invoke(assistant, { capability_id: "assistant.background.read" }, {}) as { tasks: Array<{ subject: { id: string }; asks: string[] }> };
  assert.deepEqual(copy.tasks.find(task => task.subject.id === "held")?.asks, [], "the Assistant's reading copy sees the waiting task without the original proposal title");
  assert.doesNotMatch(JSON.stringify(copy), /owned\.md|review content from the queue/);
  const imitatingPage = { ...me, user_action: { source: "web" as const, conversation_ref: `web:${project.project_id}`, message_ref: "web:copied" } };
  const unprotected = await bindActionClient(client, () => imitatingPage).invoke(mainlineActions.tasks, {});
  assert.deepEqual(unprotected.tasks.find(task => task.subject.id === "held")?.decisions, [], "web-shaped provenance alone does not reveal the proposal");
  const postTable = await home.web.post<BackgroundTasksReadResult>(route, {});
  assert.deepEqual(postTable.tasks.find(task => task.subject.id === "held")?.decisions.map(decision => decision.id), ["owned"]);
  // Put off at the page, by what it asks there, it waits for them nowhere: neither on Home nor for the Assistant, who are not shown what it proposes.
  const readsLine = () => client.invoke(assistant, { capability_id: "assistant.background.read" }, {}) as Promise<{ line: { now: Array<{ title: string }> } }>;
  const waits = async () => [(await home.web.get<{ lines: Array<{ project_id: string; waiting: number }> }>("/api/projects/lines")).lines.find(line => line.project_id === project.project_id)!.waiting,
    (await readsLine()).line.now.length, (await home.web.post<WaitingReadResult>(projectRoute + "/api/mainline/waiting", workLineWindow(Date.now()))).items.length];
  assert.deepEqual(await waits(), [1, 1, 1]);
  // Read by the person's own page, and kept: the thing's name goes there, never what it proposes.
  await fetch(`${home.origin}/api/projects/lines`, { headers: { "x-molis-work-control-token": home.controlToken } });
  const kept = readFileSync(join(home.home, "config", "project-arrival.json"), "utf8");
  assert.match(kept, /"waiting": 1/);
  for (const secret of [...row.decisions.map(decision => decision.ask), "review content from the queue", "owned.md"]) assert.ok(!kept.includes(secret), secret);
  assert.deepEqual([row.asks, copy.tasks.find(task => task.subject.id === "held")?.asks], [["owned"], []], "only that it is still open is told to everybody");
  withPersonNotices(home.home, true, ({ all }) => all.putOff({ owner_id: view.provider.plugin_id! }, { partition_id: project.project_id, object_id: "held", mark: waitingMark([row]), until: "changed" }));
  assert.deepEqual(await waits(), [0, 0, 0]);
  const answer: BackgroundTaskDecideRequest = { source: row.source, subject: row.subject, decision: "owned", role: "approve", review_version: "proposal-1" };
  const post = (input: BackgroundTaskDecideRequest) => home.web.post(route + "/decide", input);
  await assert.rejects(client.invoke(me, mainlineActions.decide, answer), { code: "actions.forbidden" }, "a user-shaped invocation needs the actual page entry");
  for (const id of ids.slice(1, -1)) await assert.rejects(post({ ...answer, decision: id }), { code: "mainline.decision_changed" }, id);
  await assert.rejects(post({ ...answer, decision: "cancelled" }), { code: "agent.review_already_decided" });
  await assert.rejects(post({ ...answer, review_version: "earlier" }), { code: "mainline.decision_changed" });
  await assert.rejects(post({ ...answer, review_version: undefined }), { code: "mainline.decision_changed" });
  session = "a-new-session";
  await assert.rejects(post(answer), { code: "mainline.decision_changed" }, "the provider is asked again");
  session = "original-session";
  substitute = true;
  await assert.rejects(post(answer), { code: "mainline.decision_changed" }, "a click on the original proposal never answers another question with the same ID");
  assert.deepEqual(plugin.state.answers, []);
  substitute = false;
  assert.deepEqual(delivered, []);

  const refuseAfterOwnerWaits = async (change: () => void, error: string) => {
    const entered = deferred(), release = deferred();
    beforeCommit = { entered, release };
    const response = post(answer);
    const refused = assert.rejects(response, { code: error });
    try {
      await Promise.race([entered.promise, refused.then(() => assert.fail("the original decision owner must be reached"))]);
      change();
    } finally {
      beforeCommit = undefined;
      release.resolve();
    }
    await refused;
    assert.equal(queue.receipt("owned")?.status, "pending");
    assert.equal((await queue.readMany(["owned"]))[0]?.decision, undefined);
    assert.deepEqual(delivered, []);
  };
  await refuseAfterOwnerWaits(() => { session = "a-new-session"; }, "mainline.decision_changed");
  session = "original-session";
  await post(answer);
  await assert.rejects(post(answer), { code: "mainline.decision_changed" });
  reportedIds = ids;
  await assert.rejects(post(answer), { code: "agent.review_already_decided" });
  assert.deepEqual(delivered, ["owned"]);
  assert.equal(queue.receipt("owned")?.decided_by, LOCAL_PERSON_ACTOR_ID);
});

test("a task's card that cannot be read is refused approval by the queue's own reason and can be rejected", { timeout: 90_000 }, async t => {
  let ids = Object.keys(reviewDocuments);
  const plugin = backgroundPlugin(() => ({ source: SOURCE, tasks: [task("held", { waiting: true, state: "approval", held_reviews: { session_id: "s", ids } }, [])] }));
  const home = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [plugin.definition] } } });
  const project = await home.createProject("Unreadable reviews");
  await startProjectPlugins(home.host, project.reference);
  const view = (await home.host.actionClient(project.reference).discover(person(project.project_id))).find(row => row.capability_id === "homebg.tasks");
  assert.ok(view?.provider.plugin_id && view.provider.plugin_install_id);
  const agents = home.host.ensureAgentService(home.home, () => { throw new Error("The served Home owns the Agent service"); });
  await agents.ready;
  const queue: AgentReviewQueue = agents.agentHost.reviews;
  const owner = { kind: "agent-review" as const, project_id: project.project_id, plugin_id: view.provider.plugin_id, install_id: view.provider.plugin_install_id };
  for (const [id, { unreadable }] of Object.entries(reviewDocuments)) {
    const document = unreadable[0]!;
    queue.request({ review_id: id, reference: { owner, id, version: "proposal-1" }, project_id: owner.project_id, plugin_id: owner.plugin_id,
      kind: document.kind, run: { session_id: "s", run_id: "run" }, requested_at: new Date().toISOString(), document });
    queue.registerDecisionHandler(id, async (_input, commit) => { const receipt = await commit(); ids = ids.filter(item => item !== id); return receipt; });
  }
  const route = `/projects/${project.project_id}/api/mainline/tasks`;
  const held = (await home.web.post<BackgroundTasksReadResult>(route, {})).tasks.find(row => row.subject.id === "held");
  assert.ok(held);
  assert.deepEqual(held.decisions.map(decision => [decision.id, decision.answers.map(answer => answer.role)]), ids.map(id => [id, ["reject"]]));
  for (const id of [...ids]) {
    const answer = (role: "approve" | "reject") => home.web.post(route + "/decide", { source: held.source, subject: held.subject, decision: id, role, review_version: "proposal-1" } satisfies BackgroundTaskDecideRequest);
    await assert.rejects(answer("approve"), { code: "agent.review_not_permitted" }, id);
    assert.equal(queue.receipt(id)?.status, "pending", id);
    await answer("reject");
    assert.equal(queue.receipt(id)?.status, "rejected", id);
  }
});

test("a hand-over whose folder the person picks is answered on the card that lets them pick: the task's row only leads there", { timeout: 90_000 }, async t => {
  const ids = ["several", "one"], delivered: string[] = [];
  const plugin = backgroundPlugin(() => ({ source: SOURCE, tasks: [task("held", { waiting: true, state: "approval", held_reviews: { session_id: "s", ids } }, [])] }));
  const home = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [plugin.definition] } } });
  const project = await home.createProject("Hand-overs");
  await startProjectPlugins(home.host, project.reference);
  const view = (await home.host.actionClient(project.reference).discover(person(project.project_id))).find(row => row.capability_id === "homebg.tasks");
  assert.ok(view?.provider.plugin_id && view.provider.plugin_install_id);
  const agents = home.host.ensureAgentService(home.home, () => { throw new Error("The served Home owns the Agent service"); });
  await agents.ready;
  const queue: AgentReviewQueue = agents.agentHost.reviews;
  const owner = { kind: "agent-review" as const, project_id: project.project_id, plugin_id: view.provider.plugin_id, install_id: view.provider.plugin_install_id };
  for (const id of ids) {
    queue.request({ review_id: id, reference: { owner, id, version: "proposal-1" }, project_id: owner.project_id, plugin_id: owner.plugin_id, kind: "tool-operation",
      run: { session_id: "s", run_id: "run" }, requested_at: new Date().toISOString(), document: { kind: "tool-operation", tool: "delegate-work", summary_text: ["Hand it over"],
        fields: [{ key: "hand-task", label_text: ["Task"], value: "Fix the form" }], ...(id === "several" ? { folders: { chosen: "guessed", items: [{ workspace_id: "guessed", name: "Site" }, { workspace_id: "docs", name: "Docs" }] } } : {}) } });
    queue.registerDecisionHandler(id, async (_input, commit) => { const receipt = await commit(); delivered.push(id); return receipt; });
  }
  const route = `/projects/${project.project_id}/api/mainline/tasks`;
  const held = (await home.web.post<BackgroundTasksReadResult>(route, {})).tasks.find(row => row.subject.id === "held");
  assert.ok(held);
  assert.deepEqual([held.waiting, held.decisions.map(decision => decision.id)], [true, ["one"]]);
  const answer = (id: string) => home.web.post(route + "/decide", { source: held.source, subject: held.subject, decision: id, role: "approve", review_version: "proposal-1" } satisfies BackgroundTaskDecideRequest);
  await assert.rejects(answer("several"), { code: "mainline.decision_changed" });
  assert.equal(queue.receipt("several")?.status, "pending");
  await answer("one");
  assert.deepEqual(delivered, ["one"]);
});

test("WLN-39 background.tasks.read lists the project's task providers through the caller's own client: rows keep their provider, a provider off in the project says nothing, one that cannot answer is an issue by its code, and what the caller may not read is not asked", { timeout: 60_000 }, async t => {
  const plugin = backgroundPlugin(project => ({ source: SOURCE, tasks: [task(`job-${project}`, { step: { text: "跑了 3 项" }, serves: [{ kind: "note", id: "n1" }] }), task("late", { updated_at: "2026-11-14T09:00:00.000Z" }, [])] }));
  const rig = await backgroundRig(t, plugin, ["A", "Off"], { off: ["Off"] });
  const a = rig.project("A"), client = typedActionClient(rig.host.actionClient(a));
  const read = await client.invoke(person(a.project_id), mainlineActions.tasks, {});
  assert.deepEqual(read.issues, []);
  assert.deepEqual(read.tasks.map(row => row.subject.id), ["late", `job-${a.project_id}`], "newest first");
  const row = read.tasks[1]!;
  assert.equal(row.source.capability_id, "homebg.tasks"); assert.deepEqual(row.origin, SOURCE);
  assert.deepEqual(row.serves, [{ kind: "note", id: "n1" }]); assert.deepEqual(row.step, { text: "跑了 3 项" });
  assert.deepEqual(row.commands.map(command => command.action), [{ capability_id: "homebg.stop", provider_id: row.source.provider_id }], "a command is pinned to the provider that answered");
  assert.deepEqual(plugin.state.calls.at(-1), { project: a.project_id, query_only: true }, "the provider is asked read-only, in the caller's project");

  // Off in the project: nothing to report, and not an issue.
  const off = rig.project("Off"), before = plugin.state.calls.length;
  assert.deepEqual(await rig.host.actionClient(off).invoke(person(off.project_id), mainlineActions.tasks, {}), { tasks: [], issues: [] });
  assert.equal(plugin.state.calls.length, before, "a provider that is off is not called");

  // A provider that fails is an issue by its code; what it says in its error stays out.
  plugin.state.answer = () => { throw new ActionError("homebg.broken", "secret detail the provider wrote", { text_key: "" }); };
  const failed = await client.invoke(person(a.project_id), mainlineActions.tasks, {});
  assert.deepEqual(failed.tasks, []);
  assert.deepEqual(failed.issues.map(issue => [issue.source.capability_id, issue.code]), [["homebg.tasks", "homebg.broken"]]);
  assert.doesNotMatch(JSON.stringify(failed), /secret detail/);
  plugin.state.answer = () => ({ tasks: "none" });
  assert.deepEqual((await client.invoke(person(a.project_id), mainlineActions.tasks, {})).issues.map(issue => issue.code), ["actions.output_invalid"]);

  // The refusal: a caller without the provider's permission gets none of its rows, and the provider is not called for it.
  plugin.state.answer = project => ({ source: SOURCE, tasks: [task(`job-${project}`)] });
  const asked = plugin.state.calls.length;
  const narrow = await client.invoke(person(a.project_id, [MAINLINE_READ_PERMISSION]), mainlineActions.tasks, {});
  assert.deepEqual(narrow.tasks, []);
  assert.equal(plugin.state.calls.length, asked, "the provider was not asked on behalf of a caller that may not read it");
  await assert.rejects(client.invoke(person(a.project_id, ["homebg:read"]), mainlineActions.tasks, {}), code("actions.forbidden"), "the read itself needs its own permission");
});

// PWA-138: a command asks the owner again and runs only what the task still offers.
test("WLN-39, WLN-34 background.tasks.command asks the provider again and runs only what the task still offers, as the person: a changed, invented or foreign command is refused and nothing is called; only the person may ask", { timeout: 60_000 }, async t => {
  const plugin = backgroundPlugin(() => ({ source: SOURCE, tasks: [task("j1"), task("j2", {}, [])] }));
  const rig = await backgroundRig(t, plugin, ["A"]);
  const a = rig.project("A"), client = typedActionClient(rig.host.actionClient(a)), me = person(a.project_id);
  const rows = (await client.invoke(me, mainlineActions.tasks, {})).tasks;
  const j1 = rows.find(row => row.subject.id === "j1")!, j2 = rows.find(row => row.subject.id === "j2")!;
  const request = (row: BackgroundTaskRow, command = row.commands[0]!) => ({ source: row.source, subject: row.subject, command });

  // What the row offers runs, as the provider's own action with the provider's own input.
  assert.deepEqual(await client.invoke(me, mainlineActions.command, request(j1)), { role: "stop", output: { stopped: "j1" } });
  assert.deepEqual(plugin.state.stops, [{ project: a.project_id, job: "j1" }]);

  // The refusals: each leaves the provider's action uncalled.
  const refused = async (input: unknown, expected: string, why: string) => {
    const before = plugin.state.stops.length;
    await assert.rejects(client.invoke(me, mainlineActions.command, input as never), code(expected), why);
    assert.equal(plugin.state.stops.length, before, `${why}: nothing was called`);
  };
  const own = j1.commands[0]!;
  await refused(request(j1, { ...own, input: { job: "j2" } }), "mainline.task_changed", "an input the task does not offer");
  await refused(request(j2, own), "mainline.task_changed", "a command the task does not offer");
  await refused({ ...request(j1), subject: { kind: "homebg_task", id: "gone" } }, "mainline.task_changed", "a task the provider no longer lists");
  await refused(request(j1, { ...own, action: { capability_id: "projects.delete", provider_id: "system.projects" } }), "mainline.task_changed", "another provider's action behind the row");
  await refused({ ...request(j1), source: { capability_id: "homebg.stop", provider_id: j1.source.provider_id } }, "mainline.source_changed", "a source that is not a task provider");
  await refused({ ...request(j1), source: { ...j1.source, provider_id: MAINLINE_PROVIDER_ID } }, "mainline.source_changed", "a source no provider answers");
  // The task changed between the read and the press: the command the page still shows is not run.
  plugin.state.answer = () => ({ source: SOURCE, tasks: [task("j1", {}, [])] });
  await refused(request(j1), "mainline.task_changed", "a task that stopped offering the command");
  plugin.state.answer = () => ({ source: SOURCE, tasks: [task("j1")] });

  // Only the person: an agent, a workflow or an MCP client cannot press the button.
  for (const audience of ["agent", "workflow", "mcp"] as const) {
    const before: number = plugin.state.stops.length;
    await assert.rejects(client.invoke(person(a.project_id, undefined, { audience }), mainlineActions.command, request(j1)), code("actions.forbidden"), audience);
    assert.equal(plugin.state.stops.length, before);
  }
  // A caller that cannot read the provider does not find it, so it cannot command it either.
  const before = plugin.state.stops.length;
  await assert.rejects(client.invoke(person(a.project_id, [MAINLINE_READ_PERMISSION, MAINLINE_CONTROL_PERMISSION]), mainlineActions.command, request(j1)), code("mainline.source_changed"), "a caller that may not read the provider cannot command it");
  assert.equal(plugin.state.stops.length, before);

  // The provider's own failure comes back as it is, with nothing retried.
  plugin.state.stop = async () => { throw new ActionError("homebg.stop_refused", "这个任务停不下来", { text_key: "" }); };
  await assert.rejects(client.invoke(me, mainlineActions.command, request(j1)), code("homebg.stop_refused"));
  assert.equal(plugin.state.stops.length, before + 1, "called once");
});

const answerTo = (job: string, role: string, verdict: string) => ({ role, action: { capability_id: "homebg.answer" }, input: { job, verdict }, summary: `${role} ${job}` });
const decision = (job: string, id: string, extra: Record<string, unknown> = {}) => ({ id, ask: `要不要改 ${job}`, why: "会改动两处", changes: [{ label: "标题", value: "旧 → 新" }, { label: "正文", value: "加一段" }],
  answers: [answerTo(job, "approve", "yes"), answerTo(job, "revise", "no"), answerTo(job, "reject", "no")], ...extra });

test("WLN-10, PWA-135 background.tasks.decide answers exactly what the task still asks, as the person: the row lists what would change; an answer to another question, a later version, another provider's action, 「改一下」 without words or words with another answer is refused and nothing is called; only the person may answer", { timeout: 60_000 }, async t => {
  const asking = () => ({ source: SOURCE, tasks: [task("j1", { state: "approval", waiting: true, decisions: [decision("j1", "q1"), decision("j1", "q2", { answers: [answerTo("j1", "approve", "yes-2")] })] }), task("j2")] });
  const plugin = backgroundPlugin(asking);
  const rig = await backgroundRig(t, plugin, ["A"]);
  const a = rig.project("A"), client = typedActionClient(rig.host.actionClient(a)), me = person(a.project_id);
  const j1 = (await client.invoke(me, mainlineActions.tasks, {})).tasks.find(row => row.subject.id === "j1")!;
  // The row carries what is asked, why, what would change, and the answers as the provider's own actions.
  assert.deepEqual(j1.decisions.map(one => [one.id, one.ask, one.why, one.changes.length, one.answers.map(answer => answer.role)]),
    [["q1", "要不要改 j1", "会改动两处", 2, ["approve", "revise", "reject"]], ["q2", "要不要改 j1", "会改动两处", 2, ["approve"]]]);
  assert.ok(j1.decisions.every(one => one.answers.every(answer => "action" in answer && answer.action.provider_id === j1.source.provider_id)), "an answer is the provider's own action");
  const ask = (decisionId: string, role: string, note?: string) => ({ source: j1.source, subject: j1.subject, decision: decisionId, role, ...(note === undefined ? {} : { note }) });

  // Each answer reaches its own question only, with the provider's own input; 「改一下」 carries the person's words.
  assert.deepEqual(await client.invoke(me, mainlineActions.decide, ask("q1", "approve") as never), { role: "approve", output: { answered: "yes" } });
  assert.deepEqual(await client.invoke(me, mainlineActions.decide, ask("q2", "approve") as never), { role: "approve", output: { answered: "yes-2" } });
  assert.deepEqual(await client.invoke(me, mainlineActions.decide, ask("q1", "revise", "  标题别改  ") as never), { role: "revise", output: { answered: "no" } });
  assert.deepEqual(plugin.state.answers, [{ project: a.project_id, job: "j1", verdict: "yes", audience: "user", principal: { kind: "human", entry: "workbench" } }, { project: a.project_id, job: "j1", verdict: "yes-2", audience: "user", principal: { kind: "human", entry: "workbench" } },
    { project: a.project_id, job: "j1", verdict: "no", note: "标题别改", audience: "user", principal: { kind: "human", entry: "workbench" } }]);

  const refused = async (input: unknown, expected: string, why: string, caller = me) => {
    const before = plugin.state.answers.length;
    await assert.rejects(client.invoke(caller, mainlineActions.decide, input as never), error => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, expected);
      if (expected === "mainline.decision_changed") assert.equal(error.text_key, "workbench.mainline.error.decision-changed");
      if (expected === "mainline.note_invalid") assert.equal(error.text_key, "workbench.mainline.error.revision-note");
      return true;
    }, why);
    assert.equal(plugin.state.answers.length, before, `${why}: nothing was called`);
  };
  await refused(ask("q2", "reject"), "mainline.decision_changed", "an answer the question does not offer");
  await refused(ask("q3", "approve"), "mainline.decision_changed", "a question the task does not ask");
  await refused({ ...ask("q1", "approve"), subject: { kind: "homebg_task", id: "j2" } }, "mainline.decision_changed", "another task, which asks nothing");
  await refused(ask("q1", "revise"), "mainline.note_invalid", "「改一下」 without the words");
  await refused(ask("q1", "revise", "   "), "mainline.note_invalid", "「改一下」 with blank words");
  await refused(ask("q1", "approve", "顺便把别的也批了"), "mainline.note_invalid", "words with an answer that takes none");
  await refused({ ...ask("q1", "approve"), source: { ...j1.source, provider_id: MAINLINE_PROVIDER_ID } }, "mainline.source_changed", "a source no provider answers");
  // The question was answered or replaced between the read and the press: the old id reaches nothing (PWA-135).
  plugin.state.answer = () => ({ source: SOURCE, tasks: [task("j1", { state: "approval", waiting: true, decisions: [decision("j1", "q1-v2")] })] });
  await refused(ask("q1", "approve"), "mainline.decision_changed", "a question the task no longer asks at that version");
  plugin.state.answer = asking;

  // A row cannot put another provider's action, or two answers of one role, behind the buttons: such a row is not listed at all.
  plugin.state.answer = () => ({ source: SOURCE, tasks: [task("j1", { decisions: [decision("j1", "q1", { answers: [{ ...answerTo("j1", "approve", "yes"), action: { capability_id: "projects.delete", provider_id: "system.projects" } }] })] }),
    task("j3", { decisions: [decision("j3", "q1", { answers: [answerTo("j3", "approve", "a"), answerTo("j3", "approve", "b")] })] }), task("j4", { decisions: [decision("j4", "q1"), decision("j4", "q1")] }), task("j5", { decisions: undefined })] });
  assert.deepEqual((await client.invoke(me, mainlineActions.tasks, {})).tasks.map(row => row.subject.id), [], "foreign action, repeated role, repeated id, no decision list");
  await refused(ask("q1", "approve"), "mainline.decision_changed", "a row that is not listed cannot be answered");
  plugin.state.answer = asking;

  // Only the person answers: an agent, a workflow or an MCP client cannot, and neither can a caller that may not read the provider.
  for (const audience of ["agent", "workflow", "mcp"] as const) await refused(ask("q1", "approve"), "actions.forbidden", audience, person(a.project_id, undefined, { audience }));
  await refused(ask("q1", "approve"), "mainline.source_changed", "a caller that may not read the provider", person(a.project_id, [MAINLINE_READ_PERMISSION, MAINLINE_CONTROL_PERMISSION]));
  await refused(ask("q1", "approve"), "actions.forbidden", "a caller without the control permission", person(a.project_id, [MAINLINE_READ_PERMISSION, "homebg:read"]));
});
