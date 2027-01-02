/** 117-4: one issue from the press to the page, with the product's Host, permissions, Assistant and Risk plugin. Only the model's answers are the test's. */
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { bindActionClient, bindActionHandler, defineArtifactPreviewAction, defineBackgroundTasksAction, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, readsWithout, setOffByItself, tellsOf, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { ALL_PLUGINS_SUBJECT_KEY, capability, WORK_RECORDS_READ_PERMISSION } from "@molis-ai/molis-work-contracts/platform/permissions";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { sessionsActions } from "@molis-ai/molis-work-contracts/services/sessions";
import { attentionEntries, overviewRows } from "@molis-ai/molis-work-plugin-sdk";
import { AssistantStore, LOCAL_OWNER_PERMISSIONS, LocalHost } from "@molis-ai/molis-work-app-local-host/testing";
import { DatabaseSync } from "node:sqlite";
import { scheduledRoundReport, startAuthority, stillReadsBy } from "../apps/local-host/dist/agent-host-start-authority.js";
import { actionPermission } from "../apps/local-host/dist/permission-host.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { DIFF_PLUGIN_ID } from "@molis-ai/molis-work-plugin-diff";
import { FEED_PLUGIN_ID } from "@molis-ai/molis-work-plugin-feed";
import { GIT_PLUGIN_ID } from "@molis-ai/molis-work-plugin-git";
import { INBOX_PLUGIN_ID } from "@molis-ai/molis-work-plugin-inbox";
import { ATTENTION_TABLE_SQL, OVERVIEW_PROVIDER_ID, OVERVIEW_TABLE_SQL, overviewReadAction, type PluginDefinition, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { TODO_ACTION_PERMISSIONS, TODO_PLUGIN_ID, todoActions } from "@molis-ai/molis-work-plugin-todo";
import { RISK_PLUGIN_ID, RISK_WRITE, riskActions } from "@molis-ai/molis-work-plugin-risk";
import { WORK_BRIEF_PLUGIN_ID, WORK_BRIEF_WRITE, workBriefActions } from "@molis-ai/molis-work-plugin-work-brief";
import { runningPartitionPlatformServices } from "../apps/local-host/dist/partition-platform-services.js";
import { shippedOwnerManifest } from "../apps/local-host/dist/host-surfaces.js";
import { issueActions, type IssuesView } from "../plugins/native/work-brief/dist/issue-actions.js";
import { PRIVATE_READS, type PrivateRead } from "../plugins/native/work-brief/dist/model.js";
import gmail from "../plugins/official-integrations/catalog/dist/services/gmail/actions.js";
import { gmailIntegrationManifest } from "../plugins/official-integrations/catalog/dist/services/gmail/index.js";
import outlook from "../plugins/official-integrations/catalog/dist/services/outlook/actions.js";
import { addProjectPlugin, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { recordingTextModel, type ModelWire } from "./fixtures/recording-text-model.js";

type Answer = string | { name: string; input: object };
type Reply = (body: ModelWire) => Answer | Promise<Answer>;
async function until<T>(what: string, read: () => Promise<T | undefined | false>): Promise<T> {
  for (const end = Date.now() + 30_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) { const value = await read(); if (value) return value; }
  throw new Error(`Never came: ${what}`);
}
async function world(t: TestContext, script: Reply[], space: "project" | "personal" = "project", fixtures: PluginDefinition[] = []) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "brief-issue-host-"))), seen: ModelWire[] = [];
  await recordingTextModel(t, home, async body => {
    if (!(body.tools as unknown[] | undefined)?.length) return "Title";
    seen.push(body);
    const next = await script.shift()?.(body) ?? "Done.";
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  });
  const f = await serveHomeRuntime(t, { homeDirectory: home, completeText: undefined, ...(fixtures.length ? { pluginFixtures: { project: fixtures } } : {}) }), project = space === "personal" ? await f.personal([WORK_BRIEF_PLUGIN_ID]) : await f.project("Screening", [WORK_BRIEF_PLUGIN_ID, RISK_PLUGIN_ID]);
  const by = person([...WORK_BRIEF_WRITE, ...RISK_WRITE, "agent:run", "notifications:write"], project.project_id), client = f.host.actionClient(project.reference);
  await f.host.inspectActions(by, project.reference);
  const action = bindActionClient(client, () => by), view = () => action.invoke(issueActions.read, {}) as Promise<IssuesView>;
  const timing = { rule: { unit: "week", every: 1, weekdays: [1, 2, 3, 4, 5] }, start: "2026-12-01", time: "08:30", time_zone: null };
  const rhythm = async () => (await action.invoke(issueActions.save, { repeat: timing as never, length: "three" })).rhythm;
  return { ...f, f, project, by, client, action, seen, view, rhythm, settled: () => until("the issue to be written or not", async () => { const now = await view(); return !now.runs.some(run => run.state === "writing") && now; }) };
}
const toolNames = (body: ModelWire) => (body.tools as { name: string }[]).map(tool => tool.name);

test("pressed for now, the Assistant reads, hands one issue in and it stands on what it was read from", { timeout: 120_000 }, async t => {
  const subject = { kind: "risk", id: "" };
  const w = await world(t, [
    () => ({ name: "read-capability", input: { capability_id: riskActions.list.capability_id, provider_id: RISK_PLUGIN_ID, input: {} } }),
    // By the short name knowledge has for it nothing could be opened from the page: refused with what to give, and the round hands in again.
    () => ({ name: "report-round", input: { changed: true, claims: [{ text: "The north gate is closed on Friday.", cites: [{ kind: "knowledge", id: "k42ee04d" }] }] } }),
    body => { assert.ok(toolNames(body).includes("report-round")); assert.match(JSON.stringify(body.messages.at(-1)), /give_the_subject_not_its_knowledge_ref/u); return { name: "report-round", input: { changed: true, claims: [{ text: "The north gate is closed on Friday.", cites: [subject] }, { text: "Doors open at 18:30." }], next: [{ text: "Tell the stalls", why: "They come by the north gate", subject }] } }; },
    body => { assert.match(JSON.stringify(body.messages.at(-1)), /kept/u); return "Handed in."; },
  ]);
  const { rhythm_id } = await w.rhythm();
  subject.id = (await w.action.invoke(riskActions.create, { title: "North gate closed", statement: "Closed on Friday afternoon.", impact: "high", likelihood: "medium" })).risk.risk_id;
  const { run } = await w.action.invoke(issueActions.write, { rhythm_id });
  assert.deepEqual([run.state, typeof run.work_id], ["writing", "string"]);
  const { issues, runs } = await w.settled(), { version, work_id } = await w.action.invoke(workBriefActions.get, { brief_id: run.run_id });
  assert.deepEqual([issues.items.map(line => line.brief_id), runs, work_id], [[run.run_id], [], run.work_id]);
  assert.deepEqual(version!.claims.map(({ text, cites, no_basis }) => [text, cites.map(cite => cite.title), no_basis ?? false]), [["The north gate is closed on Friday.", ["North gate closed"], false], ["Doors open at 18:30.", [], true]]);
  assert.equal(version!.next[0]!.subject?.id, subject.id);
  assert.ok(JSON.stringify(w.seen[0]!.messages).includes("Give a daily report to the day's changes"), "the way of writing a report is put before it");
  assert.equal(toolNames(w.seen[0]!).includes("change-capability"), false);
});

test("a time that comes with nobody there is written, its whole answer kept where it handed nothing in, and the next time stands again", { timeout: 120_000 }, async t => {
  const w = await world(t, [() => "The venue moved the doors forward.\n\nDusk is nearly full."]);
  const { rhythm_id } = await w.rhythm(), { due, timer } = runningPartitionPlatformServices(w.home)!, entry_key = `rhythm:${rhythm_id}`;
  const kept = () => due.entries({ partition_id: w.project.project_id }).items.find(entry => entry.entry_key === entry_key);
  const before = kept()!, at = new Date().toISOString();
  assert.ok(before.repeat, "the platform keeps the clock");
  due.register({ install_id: before.install_id, plugin_id: before.plugin_id, partition_id: before.partition_id }, { entry_key, due_at: at });
  timer.arm();
  const issue = await until("the issue of that time", async () => (await w.view()).issues.items[0]);
  // Nobody's page asked for it, so its words come in the language the person last used.
  assert.match(issue.title, /^(?:日报|Daily|日報) · \S/u);
  assert.match(JSON.stringify(w.seen[0]!.messages), /请撰写本期日报|Write this edition of the brief|今回の日報/u);
  assert.deepEqual([issue.issue.raw, issue.opening], [true, "The venue moved the doors forward.\n\nDusk is nearly full."]);
  assert.deepEqual([kept()?.due_at, Boolean(kept()?.repeat)], [before.due_at, true]);
  assert.deepEqual((await w.action.invoke(issueActions.running, {})).items.map(item => [item.id, item.state, item.last?.state]), [[rhythm_id, "on", "done"]]);
});

test("C-09 stopped while it is written, it is gone at once and what the round still hands in is not kept", { timeout: 120_000 }, async t => {
  let asked!: () => void, go!: () => void;
  const reached = new Promise<void>(done => { asked = done; }), stopped = new Promise<void>(done => { go = done; });
  const w = await world(t, [async () => { asked(); await stopped; return { name: "report-round", input: { changed: true, claims: [{ text: "Too late." }] } }; }]);
  const { rhythm_id } = await w.rhythm(), { run } = await w.action.invoke(issueActions.write, { rhythm_id });
  await reached;
  assert.deepEqual(await w.action.invoke(issueActions.stop, { run_id: run.run_id }), { stopped: true });
  assert.deepEqual((await w.view()).runs, []);
  go();
  // The next one is written as if that one had never been.
  const again = await w.action.invoke(issueActions.write, { rhythm_id });
  const { issues } = await w.settled();
  assert.deepEqual(issues.items.map(line => [line.brief_id, line.issue.first]), [[again.run.run_id, true]]);
});

test("in the personal space the page names the projects the person joined, and a sentence stands on one of them only while it is joined", { timeout: 120_000 }, async t => {
  const subject = { kind: "project", id: "" };
  const look = { name: "read-capability", input: { capability_id: overviewReadAction.capability_id, provider_id: OVERVIEW_PROVIDER_ID, input: { kinds: ["task"] } } }, results: string[] = [];
  /** Asked again while the index is still being read, and once it answers the round hands in. */
  const reading: Reply = async body => {
    results.push(JSON.stringify(body.messages.at(-1)));
    if (results.at(-1)!.includes("Book the terrace") || results.length > 60) return { name: "report-round", input: { changed: true, claims: [{ text: "Riverside sold 206 tickets.", cites: [subject] }] } };
    script.unshift(reading);
    await new Promise(done => setTimeout(done, 200));
    return look;
  };
  const script: Reply[] = [reading], w = await world(t, script, "personal");
  const other = await w.f.project("Riverside", [TODO_PLUGIN_ID]), apart = await w.f.project("Kitchen"), ticks = (body: object) => w.web.post("/api/settings/personal/cross-space", body);
  assert.deepEqual((await w.view()).joined, [], "nothing of another project is named before the person joins it");
  subject.id = other.project_id;
  const there = person([...TODO_ACTION_PERMISSIONS], other.project_id);
  await w.f.host.inspectActions(there, other.reference);
  await bindActionClient(w.f.host.actionClient(other.reference), () => there).invoke(todoActions.create, { title: "Book the terrace", due_date: "2026-12-30" });
  await ticks({ join: other.project_id });
  assert.deepEqual((await w.view()).joined, [{ project_id: other.project_id, title: "Riverside" }]);
  const { rhythm_id } = await w.rhythm(), { run } = await w.action.invoke(issueActions.write, { rhythm_id });
  await w.settled();
  // A model reads the day off the text: a to-do for the 30th is for the 30th here, whatever day that is in UTC.
  assert.match(results.at(-1)!, /2026-12-30T23:59:00[+-]/u);
  assert.match(results.at(-1)!, /Riverside/u);
  const cites = async () => (await w.action.invoke(workBriefActions.get, { brief_id: run.run_id })).version!.claims[0]!.cites.map(cite => [cite.title, cite.gap]);
  assert.deepEqual(await cites(), [["Riverside", undefined]]);
  await ticks({ project_id: other.project_id, project_enabled: false });
  assert.deepEqual([await cites(), (await w.view()).joined], [[["", "gone"]], []]);
  assert.ok(apart.project_id);
});

test("C-09 in the personal space, a project the person unticks while the issue is written ends it: neither the draft nor the whole answer is kept, and the page says why", { timeout: 120_000 }, async t => {
  let asked!: () => void, go!: () => void;
  const reached = new Promise<void>(done => { asked = done; }), unticked = new Promise<void>(done => { go = done; });
  const w = await world(t, [
    async () => { asked(); await unticked; return { name: "report-round", input: { changed: true, claims: [{ text: "The other project sold 206 tickets." }] } }; },
    body => { assert.doesNotMatch(JSON.stringify(body.messages.at(-1)), /"kept"/u); return "The other project sold 206 tickets."; },
  ], "personal");
  const other = await w.f.project("Riverside"), ticks = (body: object) => w.web.post("/api/settings/personal/cross-space", body);
  await ticks({ join: other.project_id });
  const { rhythm_id } = await w.rhythm();
  await w.action.invoke(issueActions.write, { rhythm_id });
  await reached;
  await ticks({ project_id: other.project_id, project_enabled: false });
  go();
  const { issues, runs } = await w.settled();
  assert.deepEqual([issues.items, runs.map(run => [run.state, run.problem?.text])], [[], [["failed", { owner: "workbench", key: "workbench.assistant.scheduled.taken-back" }]]]);
});

test("C-09 Work Brief turned off while an issue is written, and on again: neither the draft nor the whole answer is kept, the page says why at once, and the next one can be written", { timeout: 120_000 }, async t => {
  let asked!: () => void, go!: () => void;
  const reached = new Promise<void>(done => { asked = done; }), off = new Promise<void>(done => { go = done; });
  t.after(() => go());
  const w = await world(t, [() => ({ name: "report-round", input: { changed: true, claims: [{ text: "Handed in before." }] } }), async () => { asked(); await off; return "The whole answer, afterwards."; }, () => "The next one."]);
  const { rhythm_id } = await w.rhythm(), at = w.project.project_id;
  await w.action.invoke(issueActions.write, { rhythm_id });
  await reached;
  await w.web.delete(`/api/settings/projects/${at}/plugins`, { plugin_id: WORK_BRIEF_PLUGIN_ID, expected_revision: await projectPluginRevision(w.web, at) });
  await addProjectPlugin(w.web, at, WORK_BRIEF_PLUGIN_ID);
  await w.f.host.inspectActions(w.by, w.project.reference);
  const { issues, runs } = await w.settled();
  assert.deepEqual([issues.items, runs.map(run => [run.state, run.problem?.text])], [[], [["failed", { owner: "workbench", key: "workbench.assistant.scheduled.taken-back" }]]]);
  go();
  const { run } = await w.action.invoke(issueActions.write, { rhythm_id });
  assert.deepEqual((await w.settled()).issues.items.map(line => [line.brief_id, line.opening]), [[run.run_id, "The next one."]]);
});

test("C-09 in the personal space, a project ticked and unticked again while the issue is written ends it too", { timeout: 120_000 }, async t => {
  let asked!: () => void, go!: () => void;
  const reached = new Promise<void>(done => { asked = done; }), unticked = new Promise<void>(done => { go = done; });
  const w = await world(t, [async () => { asked(); await unticked; return { name: "report-round", input: { changed: true, claims: [{ text: "The other project sold 206 tickets." }] } }; }, () => "The other project sold 206 tickets."], "personal");
  const other = await w.f.project("Riverside"), ticks = (body: object) => w.web.post("/api/settings/personal/cross-space", body), { rhythm_id } = await w.rhythm();
  await w.action.invoke(issueActions.write, { rhythm_id });
  await reached;
  await ticks({ join: other.project_id });
  await ticks({ project_id: other.project_id, project_enabled: false });
  go();
  const { issues, runs } = await w.settled();
  assert.deepEqual([issues.items, runs.map(run => run.problem?.text)], [[], [{ owner: "workbench", key: "workbench.assistant.scheduled.taken-back" }]]);
});

test("a source that cannot be read as an issue is written is named in it, by what the Host offers then, and the next one is asked to go back for it", { timeout: 120_000 }, async t => {
  const LEDGER = "5b0f6a1e-3c2d-4e5f-8a9b-1c2d3e4f5a71", down = { now: false }, look: ActionDefinition = { capability_id: "ledger.look", operation: "query", action: { title: "Read the ledger", description: "Reads the ledger.", kind: "query", effect: "read", scope: "project",
    audiences: ["user", "agent"], permissions: ["storage:private"], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" } } };
  const ledger: PluginDefinition = { manifest: { plugin_uuid: LEDGER, name: "Ledger", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] }, permissions: [{ permission: "storage:private", reason: "Keeps the ledger" }], actions: [look] },
    start: async () => ({ actions: [bindActionHandler(look, async () => ({}), { availability: () => down.now ? { available: false, code: "ledger.down", reason: "Not signed in", text_key: "common.error.unavailable" } : { available: true } })] }) };
  const answer: Reply = () => ({ name: "report-round", input: { changed: true, claims: [{ text: "The gate is closed." }] } }), w = await world(t, [answer, () => "Handed in.", answer, () => "Handed in.", answer, () => "Handed in."], "project", [ledger]);
  const { rhythm_id } = await w.rhythm(), write = async () => { await w.action.invoke(issueActions.write, { rhythm_id }); return (await w.settled()).issues.items[0]!.issue; };
  const first = await write();
  down.now = true;
  const second = await write(), from = w.seen.length;
  down.now = false;
  const third = await write(), gap = { source: LEDGER, name: { literal: "Ledger" }, since: first.to };
  assert.deepEqual([first.gaps, second.gaps, third.behind], [[], [gap], [gap]]);
  assert.match(JSON.stringify(w.seen[from]!.messages), /Ledger/u, "the round is asked to go back for it");
});

test("C-11 what the person has left alone is not read for an issue, and the issue says so", { timeout: 120_000 }, async t => {
  const w = await world(t, [() => ({ name: "report-round", input: { changed: true, claims: [{ text: "The north gate is closed on Friday." }] } }), body => { assert.match(JSON.stringify(body.messages.at(-1)), /kept/u); return "Handed in."; }]), { rhythm_id } = await w.rhythm();
  assert.deepEqual((await w.action.invoke(issueActions.read_from, { permission: "feed:read", on: false })).reads.filter(one => !one.on).map(one => one.permission), ["feed:read"]);
  await w.action.invoke(issueActions.write, { rhythm_id });
  const { issues: { items: [line] }, runs } = await w.settled();
  assert.deepEqual([runs, line?.opening, line?.issue.gaps.map(gap => "permission" in gap ? gap.permission : gap.source)], [[], "The north gate is closed on Friday.", ["feed:read"]]);
});

/** Reads that are open to an Agent, of a plugin that ships with the product or a service of the platform. */
const agentReads = (actions: readonly ActionDefinition[]) => actions.filter(one => one.operation === "query" && one.action.audiences.includes("agent"));
test("C-11 each kind the person can leave alone is refused to every action that tells of it, by whatever permission that is read", () => {
  const of = (plugin: string) => agentReads(shippedOwnerManifest(plugin)!.actions ?? []), named = (actions: readonly ActionDefinition[], ...ids: string[]) => ids.map(id => { const found = actions.find(one => one.capability_id === id); assert.ok(found, id); return found; });
  const coding = of(CODING_PLUGIN_ID), mail = [gmail, outlook].flatMap(service => agentReads(service.actions.map(({ definition }) => definition as ActionDefinition)));
  const told: Record<PrivateRead, readonly ActionDefinition[]> = {
    // All of Coding's is of its conversations. A title is the conversation's too.
    "sessions:history": [...coding, ...named(agentReads(Object.values(sessionsActions) as ActionDefinition[]), "sessions.list", "sessions.project_subject.read", "sessions.history.read")],
    "workspace:read": [...named(coding, "coding.changesets.read", "coding.excerpts.read"), ...named(of(GIT_PLUGIN_ID), "git.state", "git.results", "git.operations", "git.summary"), ...named(of(DIFF_PLUGIN_ID), "diff.state")],
    "feed:read": [...of(FEED_PLUGIN_ID), ...named(of(INBOX_PLUGIN_ID), "inbox.list", "inbox.subject.read", "inbox.search.entries", "inbox.events"), ...named(mail, "gmail.message.search", "gmail.thread.read", "outlook.message.search", "outlook.thread.read")],
    "connections:use": mail,
    "work-records:read": [],
  };
  assert.ok(coding.length > 10);
  for (const permission of PRIVATE_READS) for (const { capability_id, action } of told[permission]) {
    assert.ok(readsWithout({ reads_without: [permission] }, action), `${capability_id} tells of ${permission}`);
    assert.ok(!readsWithout({}, action));
  }
  assert.ok(readsWithout({ reads_without: ["feed:read"] }, { permissions: [], tells_of: (gmailIntegrationManifest as PluginManifest).connection_services![0]!.tells_of }), "and so says the service of its accounts");
  assert.ok(readsWithout({ reads_without: ["feed:read"] }, { permissions: [], tells_of: shippedOwnerManifest(FEED_PLUGIN_ID)!.attention?.tells_of }), "and so says Feed's attention declaration");
  // The library and the list of what goes on in every project have no permission of their own for these: they go by what the plugin says there.
  const made = (plugin: string) => shippedOwnerManifest(plugin)!, preview = (plugin: string) => made(plugin).artifacts.produces.map(type => made(plugin).actions!.find(one => one.capability_id === type.preview!.capability_id)!);
  for (const [permission, actions] of [["sessions:history", [...preview(CODING_PLUGIN_ID), ...made(CODING_PLUGIN_ID).actions!.filter(({ action }) => action.output_type === "molis.background-tasks.collection.v1")]], ["workspace:read", preview(CODING_PLUGIN_ID)], ["feed:read", preview(FEED_PLUGIN_ID)]] as const) {
    assert.ok(actions.length);
    for (const { capability_id, action } of actions) assert.ok(readsWithout({ reads_without: [permission] }, action), `${capability_id} tells of ${permission}`);
  }
});

test("C-11 with the project's files left alone the round is given no folder and no tool that reads one", { timeout: 120_000 }, async t => {
  const answer: Reply = () => ({ name: "report-round", input: { changed: true, claims: [{ text: "The gate is closed." }] } }), w = await world(t, [answer, () => "Handed in.", answer, () => "Handed in."]);
  const folder = await realpath(await mkdtemp(join(tmpdir(), "brief-issue-folder-"))), path = `/projects/${w.project.project_id}/api/project-settings/directories`;
  t.after(() => rm(folder, { recursive: true, force: true }));
  await w.web.post(path, { change: "add", input: { workspace_path: folder, expected_revision: (await w.web.get<{ revision: string }>(path)).revision } });
  const { rhythm_id } = await w.rhythm(), reads = async () => { const from = w.seen.length; await w.action.invoke(issueActions.write, { rhythm_id }); await w.settled(); return toolNames(w.seen[from]!).filter(name => ["list", "search", "read"].includes(name)); };
  assert.deepEqual(await reads(), ["list", "search", "read"]);
  await w.action.invoke(issueActions.read_from, { permission: "workspace:read", on: false });
  assert.deepEqual(await reads(), []);
});

test("U-01 C-11 in the personal space, what is written for another plugin besides is read from no other project, which that one may not read itself", { timeout: 120_000 }, async t => {
  const w = await world(t, [], "personal"), other = await w.f.project("Riverside", [TODO_PLUGIN_ID]);
  await w.web.post("/api/settings/personal/cross-space", { join: other.project_id });
  const round = (...answers_plugins: string[]): ActionCallContext => ({ ...w.by, audit_actor_id: "assistant:one", audience: "agent", principal: { kind: "assistant" }, answers_plugins, skill_round: { consumer: "assistant", named: [] } });
  const look = (caller: ActionCallContext) => w.client.invoke(caller, { ...overviewReadAction, provider_id: OVERVIEW_PROVIDER_ID }, { kinds: ["task"] }).then(() => "read", error => error.code);
  assert.deepEqual([await look(round(WORK_BRIEF_PLUGIN_ID)), await look(round(WORK_BRIEF_PLUGIN_ID, TODO_PLUGIN_ID))], ["read", "actions.forbidden"]);
});

test("C-11 what was left alone is not read on another road either: not from the Inbox, by a search, from the work records or the list of what waits", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t, { completeText: undefined }), project = await f.project("Screening", [WORK_BRIEF_PLUGIN_ID, FEED_PLUGIN_ID, INBOX_PLUGIN_ID]), TITLE = "ZEBRATITLE", BODY = "ZEBRABODY";
  const client = f.host.actionClient(project.reference), plugins = [...new Set([FEED_PLUGIN_ID, INBOX_PLUGIN_ID].flatMap(id => shippedOwnerManifest(id)!.permissions.map(one => one.permission)))];
  const me = person([...LOCAL_OWNER_PERMISSIONS, ...plugins], project.project_id);
  /** As a round of the Assistant's that a plugin had opened makes its calls. */
  const round = (reads_without?: readonly string[]): ActionCallContext => ({ ...me, actor_id: LOCAL_PERSON_ACTOR_ID, audience: "agent", principal: { kind: "assistant" }, answers_plugins: [WORK_BRIEF_PLUGIN_ID], skill_round: { consumer: "assistant", named: [] }, ...(reads_without ? { reads_without } : {}) });
  const views = [...await f.host.inspectActions(me, project.reference), ...await f.host.inspectActions(round(), project.reference)];
  const call = (caller: ActionCallContext, capability_id: string, input: object) => client.invoke(caller, { capability_id, provider_id: views.find(view => view.capability_id === capability_id)!.provider.provider_id } as never, input as never);
  const { subject } = await call(me, "inbox.capture", { title: TITLE, body: BODY, request_id: "one" }) as { subject: { id: string } };
  await call(round(), "inbox.subject.read", { subject_id: subject.id });
  const { records } = await client.invoke(me, observationActions.recordsQuery, { newest_first: true }) as { records: readonly { record_id: string; subjects?: unknown }[] }, read = records.filter(record => JSON.stringify(record.subjects).includes("inbox.subject.read"));
  assert.ok(read.length, "that it was read stands on record");
  const roads: [string, object][] = [["inbox.list", {}], ["inbox.subject.read", { subject_id: subject.id }], ["search.query", { query: TITLE }], ["knowledge.search", { query: TITLE }], ["assistant.background.read", {}],
    ["observation.evidence.list", { record_ids: read.map(record => record.record_id) }]];
  let last = {};
  const told = async (caller: ActionCallContext) => last = Object.fromEntries(await Promise.all(roads.map(async ([road, input]) => [road, (road === "inbox.list" ? new RegExp(subject.id.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u") : /ZEBRA/u).test(JSON.stringify(await call(caller, road, input).catch(error => String(error.code)))) ])));
  // Until the index has it, so that nothing is taken for left out that only was not there yet.
  await until("each road to have it", async () => Object.values(await told(round())).every(Boolean)).catch(error => { throw new Error(JSON.stringify(last), { cause: error }); });
  assert.deepEqual(await told(round(["feed:read"])), Object.fromEntries(roads.map(([road]) => [road, false])));
});

test("P2-5① overview.read({ kinds: ['notification'] }) filters owners whose attention.tells_of matches reads_without while keeping other owners visible", { timeout: 120_000 }, async t => {
  const NOTICE_PLUGIN = "7d2f8b3e-5c4a-4d9f-8a11-3b4c5d6e7f80";
  const raiseNotice: ActionDefinition = { capability_id: "notice.raise", operation: "command", action: {
    title: "Raise", description: "Raise a non-private attention entry.", kind: "operation", effect: "local_write", scope: "project",
    scheduling: "concurrent", audiences: ["user"], permissions: ["storage:private", "attention:write"], subject_kinds: [],
    input_schema: { type: "object" }, output_schema: { type: "object" },
  } };
  const noticeAttention = { subjects: [{ type: "notice_item", object_kind: "notice_item", reasons: [{ id: "needs_look", attention: "needs_decision" as const }] }], waiting: ["notice_item"] };
  const noticePlugin: PluginDefinition = {
    manifest: {
      plugin_uuid: NOTICE_PLUGIN, name: "Notice", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [raiseNotice],
      permissions: [{ permission: "storage:private", reason: "Store notices" }, { permission: "attention:write", reason: "Raise notices" }],
      attention: noticeAttention,
      databases: { partition: { version: 1, read_permission: "storage:private", write_permission: "storage:private", schema: ATTENTION_TABLE_SQL } },
    },
    start: async context => ({
      actions: [bindActionHandler(raiseNotice, async () => {
        await context.services!.database!.transaction(tx => { attentionEntries(tx, noticeAttention).create({ subject_type: "notice_item", subject_id: "n-1", reason: "needs_look" }); });
        return {};
      })],
    }),
  };

  const f = await serveHomeRuntime(t, { completeText: undefined, pluginFixtures: { project: [noticePlugin] } });
  const space = await f.personal([WORK_BRIEF_PLUGIN_ID]);
  const project = await f.project("Screening", [FEED_PLUGIN_ID, INBOX_PLUGIN_ID]);
  await f.web.post("/api/settings/personal/cross-space", { join: project.project_id });
  const perms = [...new Set([FEED_PLUGIN_ID, INBOX_PLUGIN_ID].flatMap(id => shippedOwnerManifest(id)!.permissions.map(one => one.permission))), "storage:private", "attention:write"];
  const me = person([...LOCAL_OWNER_PERMISSIONS, ...perms], project.project_id);
  const client = f.host.actionClient(project.reference);
  const views = await f.host.inspectActions(me, project.reference);
  const call = (capability_id: string, input: object) => client.invoke(me, { capability_id, provider_id: views.find(view => view.capability_id === capability_id)!.provider.provider_id } as never, input as never);
  await call("inbox.capture", { title: "Secret mail", body: "Body", request_id: "cap-overview-1" });
  await call("notice.raise", {});

  const round = (reads_without?: readonly string[]): ActionCallContext => ({
    ...person([...LOCAL_OWNER_PERMISSIONS], space.project_id), audit_actor_id: "assistant:one", audience: "agent",
    principal: { kind: "assistant" }, answers_plugins: [WORK_BRIEF_PLUGIN_ID], skill_round: { consumer: "assistant", named: [] },
    ...(reads_without ? { reads_without } : {}),
  });
  const sources = async (reads_without?: readonly string[]) => {
    const res = await f.host.actionClient(space.reference).invoke(round(reads_without), { ...overviewReadAction, provider_id: OVERVIEW_PROVIDER_ID }, { kinds: ["notification"] }) as { items: Array<{ fields: Record<string, unknown> }> };
    return [...new Set(res.items.map(row => String(row.fields.source ?? "")))].sort();
  };
  await until("both Feed and Notice notifications in overview", async () => {
    const found = await sources();
    return found.includes(FEED_PLUGIN_ID) && found.includes(NOTICE_PLUGIN) ? found : false;
  });
  assert.deepEqual(await sources(["feed:read"]), [NOTICE_PLUGIN], "Feed attention notifications must be filtered out under reads_without: [feed:read] while non-Feed owners stay visible");
  const withOther = await sources(["sessions:history"]);
  assert.ok(withOther.includes(FEED_PLUGIN_ID) && withOther.includes(NOTICE_PLUGIN), "unrelated reads_without leaves both visible");
});

/** One whose two results stand in the library: of a conversation, and of nothing of the person's own. It has something going on as well, named after that conversation. */
const TALKS = "6c1e7a2f-4b3d-4c8e-9f10-2a3b4c5d6e7f";
const keepTalks: ActionDefinition = { capability_id: "talks.keep", operation: "command", action: { title: "Keep", description: "Keep both.", kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent", audiences: ["user"], permissions: ["storage:private", "artifact:write"],
  subject_kinds: [], input_schema: { type: "object", properties: { talks: { type: "integer" } } }, output_schema: { type: "object" } } };
function talks(): PluginDefinition {
  const of = (name: string) => `talks.${name}`, types = [["talk", "ZEBRATALK"], ["leaflet", "OPENLEAFLET"]] as const;
  const previews = types.map(([type]) => defineArtifactPreviewAction(of(`${type}.preview`), type, ["artifact:read"])), actions = [tellsOf(previews[0]!, "sessions:history"), previews[1]!, tellsOf(defineBackgroundTasksAction(of("tasks"), ["talk"], "Talks", ["storage:private"]), "sessions:history"), keepTalks];
  return { manifest: { plugin_uuid: TALKS, name: "Talks", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }], capabilities: { provides: [] }, ui: { contributions: [] }, actions,
    permissions: ["storage:private", "artifact:read", "artifact:write"].map(permission => ({ permission, reason: "Keeps talks" })), overview_projection: { kinds: ["background_task"] },
    artifacts: { produces: types.map(([type], at) => ({ artifact_type_id: `example.${type}`, schema_version: 1, title: type, preview: { capability_id: previews[at]!.capability_id } })), consumes: [] },
    databases: { partition: { version: 1, read_permission: "storage:private", write_permission: "storage:private", schema: OVERVIEW_TABLE_SQL } } },
  start: async context => {
    const { fixedVersions, database } = context.services!;
    return { actions: actions.map(definition => ({ ...definition, handle: async (_caller: unknown, input: unknown) => {
      if (definition === keepTalks) {
        const more = (input as { talks?: number }).talks ?? 0;
        for (let at = 1; at <= more; at++) await fixedVersions!.fix({ object_kind: "talk", object_id: `talk-${at}`, artifact_type_id: "example.talk", schema_version: 1, title: `ZEBRATALK ${at}`, content: { json: { text: "ZEBRATALK BODY" } } });
        if (more) return {};
        for (const [type, title] of types) await fixedVersions!.fix({ object_kind: type, object_id: type, artifact_type_id: `example.${type}`, schema_version: 1, title, content: { json: { text: `${title} BODY` } } });
        await database!.transaction(tx => { overviewRows(tx).upsert("background_task", { row_id: "talk", title: "ZEBRATALK", state: "running", waiting: false, updated_at: new Date().toISOString() }); });
        return {};
      }
      if (definition === actions[2]) return { source: { plugin_id: TALKS, title: "Talks" }, tasks: [] };
      const { artifact } = input as { artifact: { version_uuid: string; version: number; title: string } };
      return { subject: { kind: "artifact", id: artifact.version_uuid }, revision: String(artifact.version), title: artifact.title, media_type: "text/plain", encoding: "utf8", data: `${artifact.title} BODY`, truncated: false };
    } })) } as never;
  } };
}

test("C-11 what a plugin made of what is left alone is told of neither by the library, a search, the project's knowledge nor the list of what goes on; what it made of nothing private is", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t, { completeText: undefined, pluginFixtures: { project: [talks()] } }), space = await f.personal(), project = await f.project("Screening");
  await f.web.post("/api/settings/personal/cross-space", { join: project.project_id });
  const round = (project_id: string, reads_without?: readonly string[]): ActionCallContext => ({ ...person([...LOCAL_OWNER_PERMISSIONS], project_id), audit_actor_id: "assistant:one", audience: "agent", principal: { kind: "assistant" }, answers_plugins: [WORK_BRIEF_PLUGIN_ID],
    skill_round: { consumer: "assistant", named: [] }, ...(reads_without ? { reads_without } : {}) });
  const me = person([...LOCAL_OWNER_PERMISSIONS, "storage:private", "artifact:write"], project.project_id), client = f.host.actionClient(project.reference), views = await f.host.inspectActions(round(project.project_id), project.reference);
  const call = (caller: ActionCallContext, capability_id: string, input: object) => client.invoke(caller, { capability_id, provider_id: views.find(view => view.capability_id === capability_id)!.provider.provider_id } as never, input as never);
  await client.invoke(me, { ...keepTalks, provider_id: TALKS }, {});
  const versions = await until("both to stand in the library", async () => { const found = (await call(me, "artifacts.browse", {}) as { versions: { version_uuid: string; title: string }[] }).versions; return found.length === 2 && found; });
  const each = (input: (id: string) => object) => versions.map(({ version_uuid }) => input(version_uuid)), words = ["ZEBRATALK", "OPENLEAFLET"];
  const roads: [string, object[]][] = [["artifacts.browse", [{}]], ["artifacts.content.list", [{}]], ["artifacts.content.read", each(item_id => ({ item_id }))], ["artifacts.subject.read", each(subject_id => ({ subject_id }))],
    ["artifacts.read", each(version_uuid => ({ reference: { version_uuid }, with_content: true }))], ["artifacts.export", each(version_uuid => ({ reference: { version_uuid } }))],
    ["search.query", words.map(query => ({ query }))], ["knowledge.search", words.map(query => ({ query }))], ["knowledge.grep", words.map(pattern => ({ pattern }))], ["knowledge.list", [{}]],
    ["knowledge.read", each(id => ({ subject: { kind: "artifact", id } }))]];
  const heard = (answers: unknown) => words.filter(word => JSON.stringify(answers).includes(word));
  const told = async (without?: readonly string[]) => Object.fromEntries([...await Promise.all(roads.map(async ([road, inputs]) => [road, heard(await Promise.all(inputs.map(input => call(round(project.project_id, without), road, input).catch(error => String(error.code)))))] as const)),
    ["the round's own list", heard((await f.host.search!.knowledgeCatalog(project.project_id, views, "", { caller: { ...me, ...(without ? { reads_without: without } : {}) }, client })).catalog.pieces)] as const]);
  let last = {};
  await until("each road to have both", async () => Object.values(last = await told()).every(found => (found as string[]).length === 2)).catch(error => { throw new Error(JSON.stringify(last), { cause: error }); });
  assert.deepEqual(await told(["sessions:history"]), Object.fromEntries(Object.keys(last).map(road => [road, ["OPENLEAFLET"]])));
  assert.deepEqual(await told(["feed:read"]), last, "what is left alone is another thing");
  // However many there are of those, they take the place of nothing that may be read.
  await client.invoke(me, { ...keepTalks, provider_id: TALKS }, { talks: 45 });
  await until("all of them to be listed", async () => (await call(round(project.project_id), "knowledge.list", {}) as { total: number }).total === 47);
  const off = ["sessions:history"], found = async (road: string, input: object) => await call(round(project.project_id, off), road, input) as { hits?: { title: string }[]; cards?: { title: string }[]; pieces?: { title: string }[]; total?: number; next_cursor?: string | null };
  const [query, search, list] = [await found("search.query", { query: "BODY" }), await found("knowledge.search", { query: "BODY" }), await found("knowledge.list", {})];
  assert.deepEqual([query.hits, search.cards, list.pieces].map(rows => rows!.map(row => row.title)), [["OPENLEAFLET"], ["OPENLEAFLET"], ["OPENLEAFLET"]]);
  assert.deepEqual([query.next_cursor, list.total], [null, 1]);
  assert.deepEqual((await f.host.search!.knowledgeCatalog(project.project_id, views, "", { caller: { ...me, reads_without: off }, client })).catalog.pieces.map(piece => piece.title), ["OPENLEAFLET"]);
  assert.deepEqual([undefined, { reads_without: off }].map(reader => f.host.search!.knowledgeTally(project.project_id, views, reader).total), [47, 1], "how many there are, as the round is told");
  const goesOn = async (without?: readonly string[]) => heard(await f.host.actionClient(space.reference).invoke(round(space.project_id, without), { ...overviewReadAction, provider_id: OVERVIEW_PROVIDER_ID }, { kinds: ["background_task"] }));
  await until("what goes on to be told", async () => (await goesOn()).length);
  assert.deepEqual(await goesOn(["sessions:history"]), []);
});

test("an issue that was handed in comes through a stop of the Host before its round was over", { timeout: 150_000 }, async t => {
  let reached!: () => void;
  const there = new Promise<void>(done => { reached = done; }), never = new Promise<string>(() => {});
  const w = await world(t, [() => ({ name: "report-round", input: { changed: true, claims: [{ text: "The gate is closed." }] } }), () => { reached(); return never; }]), { rhythm_id } = await w.rhythm();
  const { run } = await w.action.invoke(issueActions.write, { rhythm_id });
  await there;
  await w.f.host.close(); w.f.server.closeAllConnections(); w.f.server.close();
  const again = await serveHomeRuntime(t, { homeDirectory: w.home, completeText: undefined });
  await again.host.inspectActions(w.by, w.project.reference);
  const action = bindActionClient(again.host.actionClient(w.project.reference), () => w.by);
  const { runs, issues } = await until("it to be settled", async () => { const now = await action.invoke(issueActions.read, {}) as IssuesView; return !now.runs.some(one => one.state === "writing") && now; });
  assert.deepEqual([runs, issues.items.map(line => [line.brief_id, line.opening])], [[], [[run.run_id, "The gate is closed."]]]);
});

test("P1-9B P1-10 P1-11: briefing report authority enforces live for_plugins reach & hands_in.over, personal-space denies after restart, and owner readsBy + pluginContext revocations", async () => {
  const OWNER = "11111111-1111-4111-8111-111111111111", OTHER = "22222222-2222-4222-8222-222222222222";
  const me = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: null };
  const heldPerms = new Set<string>([PLUGIN_CONNECTIONS_PERMISSION, WORK_RECORDS_READ_PERMISSION]);
  const service = testPermissionService({
    host: {
      enabled: () => true,
      holdsPermission: (subject, _scope, permission) => subject.kind === "plugin" && subject.pluginUuid === OWNER && heldPerms.has(permission),
      pathFloor: () => undefined,
    },
  });
  const local = Object.assign(new LocalHost({
    runtimeFactory: { open: () => ({}), close: () => {} },
    pluginPermits: actionPermission(() => service),
  }), { permissions: { service } });
  const project = { project_id: "proj-brief", storage_key: "memory:proj-brief" };
  const store = new AssistantStore(new DatabaseSync(":memory:"), undefined, () => service);
  let ownerEnabled = true, otherEnabled = true, reportWrites = 0;
  const reportDef: ActionDefinition = { capability_id: "brief.report.submit", operation: "command", action: {
    title: "Submit report", description: "Submit", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [],
    input_schema: { type: "object", properties: { text: { type: "string" } } }, output_schema: { type: "object" },
  } };
  local.actionRegistry(project).registerProvider({
    provider: { provider_id: OWNER, title: "Owner", kind: "plugin", plugin_id: OWNER, plugin_install_id: "inst-owner", project_id: project.project_id },
    definitions: [reportDef], handlers: [{ ...reportDef, handle: () => { reportWrites++; return { kept: true }; } }],
  });
  const ownerCaller = {
    plugin_id: OWNER, install_id: "inst-owner", assertActive: () => {},
    declaration: { manifest: { plugin_uuid: OWNER, permissions: [{ permission: PLUGIN_CONNECTIONS_PERMISSION, reason: "read" }, { permission: WORK_RECORDS_READ_PERMISSION, reason: "read" }] } },
  } as never;

  // Grant owner connections:use + work_records:read.
  await service.recordGrant(me, { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: `plugin:${OWNER}`, capability: capability.service(PLUGIN_CONNECTIONS_PERMISSION), origin: "explicit_grant", source: "install_consent" });
  await service.recordGrant(me, { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: `plugin:${OWNER}`, capability: capability.service(WORK_RECORDS_READ_PERMISSION), origin: "explicit_grant", source: "install_consent" });

  const hostWithReach = Object.assign(local, {
    currentProjectPluginReach: () => (id: string) => id === OWNER ? ownerEnabled : id === OTHER ? otherEnabled : true,
    projectPluginReach: async () => (id: string) => id === OWNER ? ownerEnabled : id === OTHER ? otherEnabled : true,
    assistantStore: () => store,
  }) as unknown as Parameters<typeof scheduledRoundReport>[0];

  // P2-1: disabling the owner plugin itself fails stillReadsBy even when by.permissions is empty.
  assert.equal(stillReadsBy(hostWithReach, OWNER, [], project.project_id, { permissions: [], ticks: [] }), true);
  ownerEnabled = false;
  assert.equal(stillReadsBy(hostWithReach, OWNER, [], project.project_id, { permissions: [], ticks: [] }), false, "disabled owner plugin must fail stillReadsBy even when by.permissions is empty");
  ownerEnabled = true;

  // P1-9B: disabling a for_plugins plugin mid-run blocks report.submit with zero DB write even when shared is empty.
  const report1 = await scheduledRoundReport(hostWithReach, "prologue", ownerCaller, project, { action: reportDef.capability_id }, { plugins: [OTHER], without: [] });
  const work = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "Brief", scope: project.project_id, project_ref: project, origin: null });
  store.update(LOCAL_PERSON_ACTOR_ID, work.work_id, null, { session_id: "sess-brief", scheduled_by: OWNER, opened_with: { plugins: [OTHER] }, hands_in: report1.reads_by } as never);
  const bound1 = await report1.bind({ session_id: "sess-brief" });
  assert.equal(stillReadsBy(hostWithReach, OWNER, [OTHER], project.project_id, report1.reads_by), true);
  otherEnabled = false;
  assert.equal(report1.takenBack(), true);
  assert.equal(stillReadsBy(hostWithReach, OWNER, [OTHER], project.project_id, report1.reads_by), false);
  await assert.rejects(bound1.submit({ text: "blocked" }, new AbortController().signal), { code: "actions.forbidden" });
  assert.equal(reportWrites, 0, "disabling for_plugins plugin mid-run must prevent report DB write");

  // Re-enabling after store.endHandIns set hands_in.over=true still blocks report.submit.
  store.endHandIns(LOCAL_PERSON_ACTOR_ID, project.project_id, OTHER);
  otherEnabled = true;
  await assert.rejects(bound1.submit({ text: "still blocked" }, new AbortController().signal), { code: "actions.forbidden" });
  assert.equal(reportWrites, 0, "hands_in.over=true must remain permanently blocked even after re-enable");

  // P1-11: revoking owner's connections:use or toggling pluginContext off->on (per-plugin or ALL_PLUGINS_SUBJECT_KEY) invalidates report.
  const report2 = await scheduledRoundReport(hostWithReach, "prologue", ownerCaller, project, { action: reportDef.capability_id }, { plugins: [], without: [] });
  assert.equal(report2.takenBack(), false);
  await service.patchToggle(me, { scope: { kind: "home" }, subjectKey: ALL_PLUGINS_SUBJECT_KEY, capability: capability.pluginContext, enabled: false });
  assert.equal(stillReadsBy(hostWithReach, OWNER, [], project.project_id, report2.reads_by), false);
  await service.patchToggle(me, { scope: { kind: "home" }, subjectKey: ALL_PLUGINS_SUBJECT_KEY, capability: capability.pluginContext, enabled: true });
  assert.equal(report2.takenBack(), true, "C-09: toggling global pluginContext off->on must keep takenBack true");

  const report3 = await scheduledRoundReport(hostWithReach, "prologue", ownerCaller, project, { action: reportDef.capability_id }, { plugins: [], without: [] });
  await service.patchToggle(me, { scope: { kind: "home" }, subjectKey: `plugin:${OWNER}`, capability: capability.pluginContext, enabled: false });
  await service.patchToggle(me, { scope: { kind: "home" }, subjectKey: `plugin:${OWNER}`, capability: capability.pluginContext, enabled: true });
  assert.equal(report3.takenBack(), true, "C-09: toggling per-plugin pluginContext off->on must keep takenBack true");

  const connGrant = service.listGrantsSync({ subjectKey: `plugin:${OWNER}`, capabilityPrefix: capability.service(PLUGIN_CONNECTIONS_PERMISSION), effect: "allow" })[0]!;
  await service.revoke(me, connGrant.grantId);
  assert.equal(stillReadsBy(hostWithReach, OWNER, [], project.project_id, report3.reads_by), false, "owner connections:use revocation must invalidate stillReadsBy");

  // P1-10: personal space "all projects" with newly added space:use:P = deny fails stillReadsBy after restart.
  const personalRef = { project_id: PERSONAL_SPACE_PROJECT_ID, storage_key: "memory:personal" };
  const personalScope = { kind: "partition" as const, partitionId: PERSONAL_SPACE_PROJECT_ID };
  const personalSpaceSubject = `space:${PERSONAL_SPACE_PROJECT_ID}`;
  await service.recordGrant(me, { scope: personalScope, subjectKey: personalSpaceSubject, capability: "space:cross", origin: "explicit_grant", source: "ui_toggle" });
  await service.recordGrant(me, { scope: personalScope, subjectKey: personalSpaceSubject, capability: "space:use:all", origin: "explicit_grant", source: "ui_toggle" });
  await service.setAnswer(me, { scope: personalScope, subjectKey: personalSpaceSubject, capability: "space:use:proj-a", answer: "deny" });
  const personalReport = await scheduledRoundReport(hostWithReach, "prologue", ownerCaller, personalRef, { action: reportDef.capability_id }, { plugins: [], without: [] });
  assert.deepEqual(personalReport.reads_by.denies, ["space:use:proj-a"]);
  assert.equal(stillReadsBy(hostWithReach, OWNER, [], PERSONAL_SPACE_PROJECT_ID, personalReport.reads_by), true);
  // Untick project B (simulating post-restart stillReadsBy while space:cross & space:use:all remain allow).
  await service.setAnswer(me, { scope: personalScope, subjectKey: personalSpaceSubject, capability: "space:use:proj-b", answer: "deny" });
  assert.equal(stillReadsBy(hostWithReach, OWNER, [], PERSONAL_SPACE_PROJECT_ID, personalReport.reads_by), false, "newly unticked project in personal-space all-projects mode must fail stillReadsBy");
  await local.close();
});

test("P0-1: startAuthority omits asks_person for unattended BY_ITSELF rounds so deletes:true is refused even with default:local_write = allow", async () => {
  const PLUGIN = "33333333-3333-4333-8333-333333333333";
  const me = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: "proj-unattended" };
  const service = testPermissionService();
  const local = Object.assign(new LocalHost({
    runtimeFactory: { open: () => ({}), close: () => {} },
    pluginPermits: actionPermission(() => service),
  }), { permissions: { service } });
  await service.setAnswer(me, { scope: { kind: "home" }, subjectKey: "agents", capability: capability.byDefault("local_write"), answer: "allow" });
  const project = { project_id: "proj-unattended", storage_key: "memory:proj-unattended" };
  const seenAsks: Array<boolean | undefined> = [];
  const removeDef: ActionDefinition = { capability_id: "todo.items.remove", operation: "command", action: {
    title: "Remove", description: "Remove", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [],
    deletes: true, undo: { capability_id: "todo.items.restore", input: { id: "id" } },
    input_schema: { type: "object", properties: { id: { type: "string" } } }, output_schema: { type: "object", properties: { id: { type: "string" }, title: { type: "string" } } },
  } };
  const restoreDef: ActionDefinition = { capability_id: "todo.items.restore", operation: "command", action: {
    title: "Restore", description: "Restore", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [],
    input_schema: { type: "object", properties: { id: { type: "string" } } }, output_schema: { type: "object" },
  } };
  local.actionRegistry(project).registerProvider({
    provider: { provider_id: "44444444-4444-4444-8444-444444444444", title: "Todo", kind: "plugin", plugin_id: "44444444-4444-4444-8444-444444444444", project_id: project.project_id },
    definitions: [removeDef, restoreDef],
    handlers: [removeDef, restoreDef].map(def => ({ ...def, availability: (caller: ActionCallContext) => { seenAsks.push(caller.asks_person); return { available: true as const }; }, handle: () => ({ id: "1", title: "T" }) })),
  });
  const runtime = { project_id: project.project_id, store: { path: project.storage_key, db: new DatabaseSync(":memory:") } } as never;
  const opts = { localHost: local, workspaceFor: async () => [] } as never;
  const caller = {
    plugin_id: PLUGIN, install_id: "inst-p", assertActive: () => {},
    declaration: { manifest: { plugin_uuid: PLUGIN, permissions: [] } },
  } as never;

  const unattended = await startAuthority(runtime, PLUGIN, opts, caller, { pieces_of_work: setOffByItself(undefined) });
  const unattendedViews = await (await unattended.actions!("prologue", {})).discover();
  assert.ok(seenAsks.every(value => value === undefined), "unattended BY_ITSELF round must never set asks_person: true");
  assert.equal(unattendedViews.some(view => view.capability_id === removeDef.capability_id), false, "unattended BY_ITSELF round must not be offered deletes:true even with default:local_write = allow");

  seenAsks.length = 0;
  const interactive = await startAuthority(runtime, PLUGIN, opts, caller, {});
  const interactiveViews = await (await interactive.actions!("prologue", {})).discover();
  assert.ok(seenAsks.some(value => value === true), "interactive round sets asks_person: true");
  assert.equal(interactiveViews.some(view => view.capability_id === removeDef.capability_id), true, "interactive round is offered deletes:true");
  await local.close();
});
