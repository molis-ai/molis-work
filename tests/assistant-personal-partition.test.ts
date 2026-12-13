import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { AssistantService, AssistantStore, LocalHost, assistantRelatedAction, assistantRoundActions, assistantServiceFor, ensureSystemAgentService, homeConnectorDirectory, installHostUiText, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import type { PluginActionClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { skillCatalogActions, SKILLS_PERMISSIONS, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import type { AssistantMethod, AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { TODO_PLUGIN_ID, todoActions } from "@molis-ai/molis-work-plugin-todo";
import { describeObjects } from "../apps/local-host/dist/assistant/assistant-present.js";
import { formatDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import { contextWords } from "../apps/local-host/dist/assistant/assistant-context-words.js";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { composerSourcePlugin, NOTE_KIND } from "./fixtures/composer-plugins.js";
import { grantPartitionFixture, person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { accountQuestion, homeCategoryAccounts } from "../apps/local-host/dist/agent-definitions/skill-connector-categories.js";
import { workConnectionsKey } from "../apps/local-host/dist/assistant/assistant-work-connections.js";
import { connectorAssistantModel, untilSetup } from "./fixtures/connector-assistant-model.js";
import { testProjectReference } from "./fixtures/test-home.js";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { personalPartition as personal } from "./fixtures/assistant-partition.js";
import { reply } from "./fixtures/fixture-replies.js";
import { answeringEndingReviews } from "./fixtures/ending-review.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

installHostUiText();

// Batch 110-1d (spec R15, S21): a personal work runs in the personal space, a partition like any project, wherever the person asked
// for it from. It stores the personal space's reference, so its round, memory and permissions are bound there and never to "no partition".

const board = { project_id: "board", storage_key: "memory:board" };

test("an Assistant without a personal-space resolver cannot create unbound work", () => {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  try {
    assert.throws(() => new AssistantService(store, {} as ConstructorParameters<typeof AssistantService>[1], "web-user"), /personalSpace/u);
    assert.throws(() => store.create({ actor_id: "web-user", title: "个人草稿", scope: PERSONAL_SPACE_PROJECT_ID, project_ref: board, origin: null }), { code: "assistant.scope" });
    assert.deepEqual(store.list("web-user"), []);
    const work = store.create({ actor_id: "web-user", title: "个人草稿", scope: PERSONAL_SPACE_PROJECT_ID, project_ref: personal, origin: null });
    db.prepare("UPDATE assistant_works SET body=json_remove(body, '$.project_ref') WHERE work_id=?").run(work.work_id);
    assert.throws(() => store.get("web-user", work.work_id), { code: "assistant.scope" });
  } finally { db.close(); }
});

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "molis-personal-partition-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const modelEndpoint = await loopbackModel(t, answeringEndingReviews(text => reply(undefined, text), async () => reply(undefined, "好的。")));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "io.molis.work.personal-partition", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  let asked = 0;
  const service: AssistantService = new AssistantService(store, { pages: async () => ["home"], host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work)), projectTitle: async () => "项目",
    personalSpace: async () => { asked++; return personal; },
    scopeActions: async () => ({ discover: async () => [], invoke: async () => ({ events: [], issues: [] }) }) }, "web-user");
  t.after(async () => { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); });
  return { service, store, asked: () => asked };
}

test("110-1d: personal work asked from a project page, the Home or the personal space runs in the personal space", { timeout: 90_000 }, async t => {
  const { service, store, asked } = await fixture(t);
  const fromProject = await service.send({ text: "记一下我自己的事", scope: PERSONAL_SPACE_PROJECT_ID, request_id: "req-personal-0001" }, { project_ref: board });
  assert.deepEqual(store.get("web-user", fromProject.work.work_id).project_ref, personal, "the person's own work leaves the project for the personal space");
  assert.equal(asked(), 1);
  const fromHome = await service.send({ text: "今天有什么要办", request_id: "req-personal-0002" }, {});
  assert.deepEqual(fromHome.work.scope, { kind: "project", project_id: PERSONAL_SPACE_PROJECT_ID });
  assert.deepEqual(store.get("web-user", fromHome.work.work_id).project_ref, personal);
  assert.equal(asked(), 2);
  // On the personal space's own page the page's reference is the partition: nothing else is asked.
  const here = await service.send({ text: "在个人空间里整理", scope: PERSONAL_SPACE_PROJECT_ID, request_id: "req-personal-0003" }, { project_ref: personal });
  assert.deepEqual(store.get("web-user", here.work.work_id).project_ref, personal);
  assert.deepEqual(here.work.scope, fromHome.work.scope);
  assert.deepEqual(fromProject.work.scope, fromHome.work.scope);
  assert.equal(asked(), 2);
  // Project work stays in its project.
  const inProject = await service.send({ text: "项目里的事", request_id: "req-personal-0004" }, { project_ref: board });
  assert.deepEqual(store.get("web-user", inProject.work.work_id).project_ref, board);
  // Memory binds the personal work to the personal space, like any partition's work.
  assert.deepEqual(service.memorySessionBinding(fromHome.work.work_id).project_ref, personal);
});

test("a plugin in the personal space finds the result of a Home work, while the same plugin in another project cannot", async t => {
  const notes = composerSourcePlugin(), object = { kind: NOTE_KIND, id: "draft" };
  const clients = new Map<string, PluginActionClient>();
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [{ ...notes.definition, start(context) {
    clients.set(context.project_id!, context.services!.actions!);
    return notes.definition.start!(context);
  } }] } });
  await connectorAssistantModel(t, f.home, () => "完成。", undefined, f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog));
  const system = ensureSystemAgentService(f.host, f.home);
  const { service } = assistantServiceFor({ localHost: f.host, homeDirectory: f.home, projectReference: testProjectReference(f.host, f.home),
    agentHost: system.agentHost, agentReady: () => system.ready, projectTitle: async () => null, pages: async () => ["home"] });
  const work = await f.web.post<AssistantSendResult>("/api/assistant/send", { text: "整理这份文稿", request_id: "personal-result-01" });
  await service.outcomes.receiveResult(work.work.work_id, { object, source: { surface: "notes" } });
  for (const space of [await f.personal(), await f.project("Other project")]) {
    await grantPartitionFixture(f.host, space, notes.id);
    const result = await clients.get(space.project_id)!.invoke(assistantRelatedAction, object);
    assert.deepEqual(result.works.map(row => [row.work_id, row.relation]), space.project_id === PERSONAL_SPACE_PROJECT_ID ? [[work.work.work_id, "result"]] : []);
  }
});

test("Home accepts a personal work's account choice after another project is refused", async t => {
  const f = await serveHomeRuntime(t), other = await f.project("Atlas");
  await homeConnectorDirectory(f.home);
  const selected = withConnectorConnections(f.home, store => {
    store.createToken({ serviceId: "linear", displayName: "Team A", token: "fixture-a" });
    return store.createToken({ serviceId: "linear", displayName: "Team B", token: "fixture-b" }).connection_id;
  });
  const category = "project-tracker";
  const choice = accountQuestion(category, (await homeCategoryAccounts(f.home)).get(category)!);
  assert.ok(choice.choices.some(row => row.connection_id === selected));
  await connectorAssistantModel(t, f.home, (_body, turn) => turn === 1
    ? { name: "ask-user", input: { why: "Select an account", questions: [{ id: choice.id, type: "choice", prompt: "Which account?",
      options: choice.choices.map(({ label }) => ({ label })) }] } }
    : "Done.", undefined, f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog));
  const { work } = await f.web.post<AssistantSendResult>("/api/assistant/send", { text: "Choose an account", request_id: crypto.randomUUID() });
  const path = "/api/assistant/works/" + work.work_id, store = f.host.assistantStore!();
  const { run_id, awaiting_input: [pending] } = await untilSetup(async () =>
    (await f.web.get<AssistantWorkView>(path)).rounds.find(round => round.awaiting_input.length), "the account question");
  const question = pending!.questions![0]!, label = choice.choices.find(row => row.connection_id === selected)!.label;
  const answer = { run_id, pending_id: pending!.pending_id, pending_revision: pending!.pending_revision,
    answers: [{ question: question.index, indexes: [question.options.find(row => row.label === label)!.index] }] };
  const binding = () => store.setting(LOCAL_PERSON_ACTOR_ID, workConnectionsKey(work.work_id));
  await assert.rejects(f.web.post(`/projects/${other.project_id}${path}/answer`, answer), { status: 403, code: "assistant.scope" });
  assert.equal(binding(), null);
  await f.web.post(path + "/answer", answer);
  assert.deepEqual(JSON.parse(binding()!), { [category]: selected });
});

test("the Assistant HTTP entry refuses a non-string scope before a send or page card", async t => {
  const f = await serveHomeRuntime(t);
  for (const scope of [null, {}, false]) {
    for (const path of ["/api/assistant/send", "/api/assistant/cards"]) {
      await assert.rejects(f.web.post(path, { scope, text: "Draft", request_id: crypto.randomUUID() }), { status: 403, code: "assistant.scope" });
    }
  }
  assert.deepEqual(f.host.assistantStore!().list(LOCAL_PERSON_ACTOR_ID), []);
});

test("Home lists the personal space's plugin roles, selected methods and capabilities, even when another partition has removed the plugin", async t => {
  const f = await serveHomeRuntime(t);
  const space = await f.personal([TODO_PLUGIN_ID]), client = f.host.actionClient(space.reference), caller = person(SKILLS_PERMISSIONS, space.project_id);
  const catalog = await client.invoke(caller, skillCatalogActions.list, {}) as { skills: SkillCatalogEntry[] };
  const method = catalog.skills.find(row => row.pack.plugin_id === TODO_PLUGIN_ID && row.ref.skill_id === "todo-organize");
  assert.ok(method);
  await client.invoke(caller, skillCatalogActions.setState, { scope: "home", install_id: method.ref.install_id, skill_id: method.ref.skill_id, state: "manual" });
  const other = await f.project("No Todo here", [TODO_PLUGIN_ID]);
  await f.web.delete(`/api/settings/projects/${other.project_id}/plugins`, { plugin_id: TODO_PLUGIN_ID, expected_revision: await projectPluginRevision(f.web, other.project_id) });
  for (const [prefix, expected] of [["", true], ["/projects/personal", true], [`/projects/${other.project_id}`, false]] as const) {
    const { methods } = await f.web.get<{ methods: AssistantMethod[] }>(prefix + "/api/assistant/methods");
    const { capabilities } = await f.web.get<{ capabilities: Array<{ capability_id: string }> }>(prefix + "/api/assistant/capabilities");
    assert.equal(methods.some(row => row.kind === "role" && row.plugin_id === TODO_PLUGIN_ID && row.role_id === "organizer"), expected, prefix);
    assert.equal(methods.some(row => row.kind === "skill" && row.skill.ref.install_id === method.ref.install_id && row.skill.ref.skill_id === method.ref.skill_id), expected, prefix);
    assert.equal(capabilities.some(row => row.capability_id === todoActions.list.capability_id), expected, prefix);
  }
});

test("the round's situation and moved objects use the requested language for both kinds of destination", async t => {
  const db = new DatabaseSync(":memory:");
  const store = new AssistantStore(db);
  const at = "2026-12-10T12:34:00.000Z";
  const service = new AssistantService(store, { personalSpace: async () => personal, pages: async () => [], timeZone: "UTC",
    host: async () => { throw new Error("unexpected run"); }, authority: async () => { throw new Error("unexpected round"); } }, "web-user", () => new Date(at));
  t.after(() => { service.continuations.close(); db.close(); });
  const work = store.create({ actor_id: "web-user", title: "Draft", scope: personal.project_id, project_ref: personal, origin: { surface: "notes", title: "Notes" } });
  const picture = "Sketch {title}, version B";
  store.addRound(work.work_id, { run_id: "with-picture", started_at: at, text: "", context: null,
    materials: [{ kind: "image", material_id: "image", title: picture, explicit: true }] });
  for (const locale of ["en", "ja", "zh"] as const) {
    const words = contextWords(locale);
    const round: { materials: Array<{ material_id: string; text: string }> } = await service["materials"].roundMaterials(work, [], null, [], [], false, true, locale);
    const situation = round.materials.find(material => material.material_id === "situation")!.text;
    const expectedSituation = [
      words.text("time", { local: `${formatDate(at, "datetime", locale, { time_zone: "UTC" })} [2026-12-10T12:34:00+00:00]`, zone: "UTC" }),
      words.text("personalWork", { title: work.title }),
      words.text("originPage", { page: "Notes" }),
      words.text("pictures", { titles: words.text("quotedTitle", { title: picture }) }),
    ];
    assert.deepEqual(situation.split("\n"), expectedSituation);
    for (const name of ["Draft", "Notes", picture, "scope=project", "scope=personal"]) assert.ok(situation.includes(name), situation);
    const objects = describeObjects((["personal", "project"] as const).map(kind => ({
      relation: "material", subject: { kind: "note", id: kind }, title: "Draft", state: "moved", moved_to: { kind, title: "Atlas" },
      recorded_at: work.created_at, recorded_revision: null, current_revision: null,
    })), words);
    for (const expected of [words.text("personalDestination"), words.text("projectDestination", { title: "Atlas" }), "Atlas", "Draft"]) assert.ok(objects.includes(expected), objects);
    if (locale === "en") assert.doesNotMatch(situation + objects, /\p{Script=Han}/u);
  }
});
