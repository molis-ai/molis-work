// T-133 slice 1 (PG-060): a plugin's stage reads its own data through the read action its stage-opening Manifest view declares
// (`stage_data`), under the same rule as `settings_data`. The Host calls it as the person in the project with only that action's own
// permissions and knows no plugin by name: the page, and `GET /api/stage/<plugin>` that redraws the stage in place. Schedule is the
// first plugin drawn this way.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition, type ActionReference, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { BUILTIN_PLUGIN_CATALOG, stageDataAction, renderStagePage } from "@molis-ai/molis-work-app-workbench";
import { scheduleActions, scheduleManifest } from "@molis-ai/molis-work-plugin-schedule";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { MolisWorkLocalHost, declaredStageData, molisWorkHostProjectReference, resolveWebControlToken } from "@molis-ai/molis-work-app-local-host";
import { LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { DECLARATION_PLUGIN_ID, declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";
import { homeProbe } from "./fixtures/home-runtime.js";
import { goalApplicationOf } from "./fixtures/goal-application.js";

type Part = Record<string, unknown>;

const readAction = (over: Part = {}, id = "notes.snapshot", version = 1) => ({ capability_id: id, version, operation: "query", action: {
  title: "读取", description: "读取舞台的数据", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [],
  input_schema: { type: "object" }, output_schema: { type: "object" }, ...over } });
/** A Manifest whose views are `views`, each drawn by its own contribution, with `actions` as its own actions. */
const withViews = (views: Part[], actions: unknown[] = [readAction()]) => declarationManifest({ actions,
  ui: { contributions: views.map(view => `${DECLARATION_PLUGIN_ID}.${String(view.view_id)}`), views } });
const navigator = (over: Part = {}): Part => ({ view_id: "main", slot: "navigator", title: "Main", icon: "note", stage_data: { action: "notes.snapshot" }, ...over });
const NO_ACTION = "视图 main 的 stage_data 指向 notes.snapshot，本 Manifest 没有这个只读、面向用户（audience user）、只有一个版本的查询动作";

const DECLARATION_RULES: ReadonlyArray<{ rule: string; manifest: Record<string, unknown>; expected: string }> = [
  { rule: "the navigator view that opens the stage names a read of its own for the person", manifest: withViews([navigator()]), expected: "" },
  { rule: "the stage view names it while a navigator lists the plugin", manifest: withViews([navigator({ stage_data: undefined }), { view_id: "board", slot: "stage", title: "Board", stage_data: { action: "notes.snapshot" } }]), expected: "" },
  { rule: "a navigator view that does not open the stage", manifest: withViews([navigator(), { view_id: "board", slot: "stage", title: "Board" }]),
    expected: "视图 main 的 stage_data 只用于打开舞台的视图（board）" },
  { rule: "a second navigator view", manifest: withViews([navigator({ stage_data: undefined }), navigator({ view_id: "more" })]),
    expected: "视图 more 的 stage_data 只用于打开舞台的视图（main）" },
  { rule: "a settings view", manifest: withViews([navigator({ slot: "settings" })]), expected: "视图 main 的 stage_data 只用于打开舞台的视图（stage 或 navigator）" },
  { rule: "a side view", manifest: withViews([navigator({ slot: "side" })]), expected: "视图 main 的 stage_data 只用于打开舞台的视图（stage 或 navigator）" },
  { rule: "stage_data without an action", manifest: withViews([navigator({ stage_data: {} })]), expected: "视图 main 的 stage_data 必须写明 action" },
  { rule: "stage_data that is not an object", manifest: withViews([navigator({ stage_data: "notes.snapshot" })]), expected: "视图 main 的 stage_data 必须写明 action" },
  { rule: "another plugin's action", manifest: withViews([navigator({ stage_data: { action: "schedule.tasks.list" } })]),
    expected: "视图 main 的 stage_data 指向 schedule.tasks.list，本 Manifest 没有这个只读、面向用户（audience user）、只有一个版本的查询动作" },
  { rule: "a command", manifest: withViews([navigator()], [{ ...readAction(), operation: "command", action: { ...readAction().action, kind: "operation" } }]), expected: NO_ACTION },
  { rule: "a query that writes", manifest: withViews([navigator()], [readAction({ effect: "local_write" })]), expected: NO_ACTION },
  { rule: "an action that is not for the person", manifest: withViews([navigator()], [readAction({ audiences: ["workflow", "agent"] })]), expected: NO_ACTION },
  { rule: "an action declared in two versions", manifest: withViews([navigator()], [readAction(), readAction({}, "notes.snapshot", 2)]), expected: NO_ACTION },
];

for (const { rule, manifest, expected } of DECLARATION_RULES) {
  test(`RAC-2500 stage data declaration: ${rule}`, () => {
    assert.equal(manifestProblems(manifest), expected);
  });
}

test("RAC-2500 Schedule's stage-opening view names its own task list, and the workbench reads the action from the Manifest alone", () => {
  assert.equal(manifestProblems(scheduleManifest), "");
  assert.equal(stageDataAction(scheduleManifest), scheduleManifest.actions!.find(action => action.capability_id === scheduleActions.list.capability_id));
  assert.equal(stageDataAction(scheduleManifest)?.capability_id, "schedule.tasks.list");
  const declaring = BUILTIN_PLUGIN_CATALOG.filter(entry => stageDataAction(entry.manifest)).map(entry => entry.project_plugin_id);
  assert.deepEqual(declaring, ["goals", "inbox", "schedule", "feed"], "each owner declares its own stage read");
});

/** A binder that records the action each stage read is bound for, and answers through `answer`. */
function recordingBinder(answer: (capabilityId: string) => unknown) {
  const bound: string[] = [];
  const bind = (action: ActionDefinition): BoundActionClient => {
    bound.push(`${action.capability_id}@${action.version}`);
    return { discoverOne: async () => undefined, discover: async () => [], invoke: async definition => answer(definition.capability_id) as never };
  };
  return { bound, bind };
}

test("RAC-2505 a stage read is bound for its own action alone, and only for the plugins the page shows", async () => {
  const { bound, bind } = recordingBinder(() => ({ jobs: [], tasks: [], operations: [] }));
  assert.deepEqual(await declaredStageData(["schedule", "goals"], bind), { goals: { jobs: [], tasks: [], operations: [] }, schedule: { jobs: [], tasks: [], operations: [] } });
  assert.deepEqual(bound, ["goals.stage.read@1", `${scheduleActions.list.capability_id}@${scheduleActions.list.version}`]);
  const none = recordingBinder(() => { throw new Error("not called"); });
  assert.deepEqual(await declaredStageData(["pages"], none.bind), {}, "no shown plugin declares a stage read");
  assert.deepEqual(none.bound, [], "a plugin the page does not show is not asked");
});

for (const code of ["actions.plugin_disabled", "actions.missing", "actions.forbidden"]) {
  test(`RAC-2504 a plugin that answers ${code} has no stage data, and the page still draws`, async () => {
    const { bind } = recordingBinder(() => { throw new ActionError(code, "不在"); });
    assert.deepEqual(await declaredStageData(["schedule"], bind), {});
  });
}

test("RAC-2504 any other failure of a stage read is the page's to show, not an empty stage", async () => {
  const { bind } = recordingBinder(() => { throw new Error("库坏了"); });
  await assert.rejects(declaredStageData(["schedule"], bind), /库坏了/);
});

/**
 * A Home with two projects, one showing Schedule and one not, served by the real web server over a real local Host; `actions` writes
 * Schedule's tasks as a person who may. Everything is closed and removed after the test.
 */
async function servedHome(t: TestContext, options: NonNullable<ConstructorParameters<typeof MolisWorkLocalHost>[0]> = {}) {
  const home = await mkdtemp(join(tmpdir(), "stage-data-"));
  const { scheduled, bare } = await withMolisWorkProjectCatalog({ homeDirectory: home }, async catalog => {
    const make = async (name: string) => { const { project_id } = await catalog.createProject({ display_name: name, actor_id: "test" }); catalog.addProjectPlugin({ project_id, plugin_id: "goals", actor_id: "test" }); return project_id; };
    const scheduledId = await make("有 Schedule"), bareId = await make("没有 Schedule");
    if (!catalog.listProjectPlugins(scheduledId).includes("schedule")) catalog.addProjectPlugin({ project_id: scheduledId, plugin_id: "schedule", actor_id: "test" });
    if (catalog.listProjectPlugins(bareId).includes("schedule")) catalog.removeProjectPlugin({ project_id: bareId, plugin_id: "schedule", actor_id: "test" });
    return { scheduled: catalog.getProject(scheduledId), bare: catalog.getProject(bareId) };
  });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, ...options });
  const reference = molisWorkHostProjectReference({ databasePath: scheduled.database_path, projectId: scheduled.project_id });
  const caller: ActionCallContext = { actor_id: "person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: reference.project_id, permissions: ["schedule:read", "schedule:write"] };
  const actions = bindActionClient(host.actionClient(reference), () => caller);
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close(); await rm(home, { recursive: true, force: true });
  });
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const base = (projectId: string) => `${origin}/projects/${encodeURIComponent(projectId)}`;
  const web = new LocalHostHttpClient({ origin, controlToken: resolveWebControlToken({ homeDirectory: home }) });
  return { host, scheduled, bare, actions, base, web };
}

test("RAC-2501 RAC-2502 RAC-2503 the page and its redraw take Schedule's stage from its own read; a plugin the project does not show, or one without a stage read, has no redraw", { timeout: 60_000 }, async t => {
  const { scheduled, bare, actions, base } = await servedHome(t);
  await actions.invoke(scheduleActions.createTask, { title: "Morning digest", instructions: "Read the news", time: "08:00" });

  // RAC-2501: the page's Schedule stage carries the task its own read lists.
  const page = await fetch(`${base(scheduled.project_id)}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Morning digest/);

  // RAC-2502: the stage is drawn again in place, from a fresh read: a task made after the page shows up in the redraw.
  await actions.invoke(scheduleActions.createTask, { title: "Evening review", instructions: "Close the day", time: "20:00" });
  const redraw = await fetch(`${base(scheduled.project_id)}/api/stage/schedule`);
  assert.equal(redraw.status, 200);
  assert.equal(redraw.headers.get("cache-control"), "no-store");
  const html = await redraw.text();
  assert.match(html, /data-schedule-workbench/);
  assert.match(html, /Morning digest/);
  assert.match(html, /Evening review/);

  // RAC-2503: a project that does not show Schedule is refused before anything is drawn or read.
  const refused = await fetch(`${base(bare.project_id)}/api/stage/schedule`);
  assert.equal(refused.status, 403);
  assert.equal((await refused.json() as { code: string }).code, "actions.plugin_disabled");
  // A plugin whose stage declares no read, or a path below a plugin, is not this route's: the page has no such redraw.
  for (const path of ["/api/stage/pages", "/api/stage/schedule/tasks", "/api/stage/no-such-plugin"]) {
    const response = await fetch(base(scheduled.project_id) + path);
    assert.notEqual(response.status, 200, path);
    assert.doesNotMatch(await response.text(), /data-schedule-workbench/, path);
  }
});

// T402 accepted internal-read mode preserves the external single entrance and gives its handler only the same person's
// precise owner references and the other providers' reads the permission service lets the owner reach (batch 113 P 0b), with effect
// execution refused. The unchanged default binder is checked in local-web-actions.
test("RAC-2505 the page and redraw keep the person, owner references, read-only effects and current authority checks", { timeout: 60_000 }, async t => {
  const { host, scheduled, actions, base } = await servedHome(t);
  await actions.invoke(scheduleActions.createTask, { title: "Morning digest", instructions: "Read the news", time: "08:00" });
  const callers: ActionCallContext[] = [], actionClient = MolisWorkLocalHost.prototype.actionClient;
  t.mock.method(host, "actionClient", (reference: Parameters<typeof actionClient>[0]) => {
    const client = actionClient.call(host, reference);
    return { discover: (context: ActionCallContext) => client.discover(context), invoke(context: ActionCallContext, action: ActionReference, input: unknown) {
      if (action.capability_id === scheduleActions.list.capability_id) callers.push(context);
      return client.invoke(context, action, input);
    } };
  });
  for (const path of ["/", "/api/stage/schedule"]) {
    callers.length = 0;
    const response = await fetch(base(scheduled.project_id) + path);
    assert.equal(response.status, 200, path);
    assert.match(await response.text(), /Morning digest/, path);
    assert.equal(callers.length, 1, `${path}: the stage read is called once`);
    const [caller] = callers;
    assert.deepEqual([caller!.actor_id, caller!.audience, caller!.project_id], [LOCAL_PERSON_ACTOR_ID, "user", scheduled.project_id], path);
    assert.ok(scheduleActions.list.action.permissions.every(permission => caller!.permissions.includes(permission)), path);
    assert.deepEqual(caller!.allowed_effects, ["read"], `${path}: an internal read cannot execute writes or paid queries`);
    assert.equal(caller!.query_only, undefined, `${path}: promotion metadata may remain visible`);
    const own = new Set(scheduleManifest.actions!.map(action => `${action.capability_id}@${action.version}`));
    const provider = caller!.allowed_actions!.find(reference => reference.capability_id === scheduleActions.list.capability_id)!.provider_id;
    assert.ok(caller!.allowed_actions!.every(reference => own.has(`${reference.capability_id}@${reference.version}`) || reference.provider_id !== provider),
      `${path}: another provider's read is the permission service's to let through, never Schedule's own under another name`);
    assert.ok(provider && caller!.allowed_actions!.filter(reference => own.has(`${reference.capability_id}@${reference.version}`)).every(reference => reference.provider_id === provider), `${path}: own references stay on the selected provider`);
    assert.equal(typeof caller!.validate_authority, "function", `${path}: the installation's grant is still checked per call`);
  }
});


test("QEA-94 a Goal refresh reads its owner without rereading another shown plugin's stage", { timeout: 60_000 }, async t => {
  // The probe runs in the project's partition (batch 109-3: no Home runtime runs an ordinary plugin).
  const probe = homeProbe("fragmentcreate", undefined, "project"), contribution_id = `${probe.id}.stage`, start = probe.definition.start;
  probe.definition.manifest = { ...probe.definition.manifest, ui: { contributions: [contribution_id], views: [{ view_id: "notes", slot: "navigator", title: "Fragment notes", contribution_id,
    creates: { station: "fragment-notes", title: "Fragment note" } }] } };
  probe.definition.start = async context => ({ ...await start(context), views: [{ descriptor: { contribution_id, kind: "embedded", label: "Fragment notes", slots: [],
    surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }] }, render: () => "<section>Fragment notes</section>" }] });
  const { host, scheduled, actions, base } = await servedHome(t, { pluginFixtures: { project: [probe.definition] } });
  // A Host fixture runs in every partition without being added to the project. A project offers a view's `creates` only for a plugin it
  // shows, and a fixture cannot be added to it, so the creation entry the Home fixture contributed is not asserted here any more (batch
  // 109-3); `project-page-shown-plugins` and `work-placement-plugins.e2e` cover a shown plugin's creation entry.
  await actions.invoke(scheduleActions.createTask, { title: "Unrelated stage", instructions: "Keep the actual Schedule consumer", time: "08:00" });
  const calls: string[] = [], actionClient = host.actionClient.bind(host);
  t.mock.method(host, "actionClient", (reference: Parameters<typeof actionClient>[0]) => {
    const client = actionClient(reference);
    return { discover: (...args: Parameters<typeof client.discover>) => client.discover(...args),
      invoke(context: ActionCallContext, action: ActionReference, input: unknown) {
        calls.push(action.capability_id); return client.invoke(context, action, input);
      } };
  });
  const page = await fetch(base(scheduled.project_id) + "/");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Unrelated stage/);
  assert.equal(calls.filter(id => id === scheduleActions.list.capability_id).length, 1, "the whole page still reads the actual shown stage");
  const reference = molisWorkHostProjectReference({ databasePath: scheduled.database_path, projectId: scheduled.project_id });
  await host.actionClient(reference).invoke({ actor_id: "person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: reference.project_id, permissions: ["goals:read", "goals:write"] },
    goalsActions.create, { goal_id: "FRAGMENT", title: "Actual Goal owner", outcome: "Read current owner facts", idempotency_key: "fragment-goal" });
  for (const path of ["/api/board/refresh?view=current&goal_id=FRAGMENT", "/api/goals/FRAGMENT/document", "/api/board/momentum?goal_id=FRAGMENT"]) {
    calls.length = 0;
    const fragment = await fetch(base(scheduled.project_id) + path);
    assert.equal(fragment.status, 200, path);
    const html = await fragment.text();
    if (path.includes("refresh")) assert.match(html, /id="molis-work-data"/);
    if (!path.includes("momentum")) {
      assert.match(html, /Actual Goal owner/);
    }
    assert.equal(calls.filter(id => id === "goals.stage.read").length, 1, `${path}: the Goal fragment retains its actual owner read`);
    assert.equal(calls.filter(id => id === scheduleActions.list.capability_id).length, 0, `${path}: a Goal fragment must not read the unrelated Schedule stage`);
  }
});

test("QEA-112 the Goal collection projection keeps navigation without reading or rendering a selected document", { timeout: 60_000 }, async t => {
  const { host, scheduled, base } = await servedHome(t);
  const reference = molisWorkHostProjectReference({ databasePath: scheduled.database_path, projectId: scheduled.project_id });
  const caller: ActionCallContext = { actor_id: "person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: reference.project_id, permissions: ["goals:read", "goals:write"] };
  const client = host.actionClient(reference), actions = bindActionClient(client, () => caller);
  await actions.invoke(goalsActions.create, { goal_id: "COLLECTION", title: "Collection owner", outcome: "Keep the selected document separate", idempotency_key: "collection-goal" });
  const originalPrepare = DatabaseSync.prototype.prepare;
  let timelines = 0;
  // Goals runs inside the ExtensionHost (113-5 ②); spy on Host-side timeline-page queries (limit > 1, excluding cursor-only limit=1 / report / intent queries).
  t.mock.method(DatabaseSync.prototype, "prepare", function(this: DatabaseSync, sql: string, ...rest: unknown[]) {
    const stmt = (originalPrepare as (...args: unknown[]) => unknown).call(this, sql, ...rest) as { all?: (...params: unknown[]) => unknown };
    if (/SELECT\s+\*,\s*rowid\s+AS\s+stored_row\s+FROM\s+goal_work_events\s+WHERE\s+goal_id\s*=\s*\?(?:\s+AND\s+journal_seq\s*<\s*\?)?\s+ORDER\s+BY\s+journal_seq\s+DESC\b/i.test(sql) && typeof stmt?.all === "function") {
      const origAll = stmt.all.bind(stmt);
      stmt.all = (...params: unknown[]) => {
        const limit = params.at(-1);
        if (typeof limit === "number" && limit > 1) timelines++;
        return origAll(...params);
      };
    }
    return stmt;
  });
  const full = await actions.invoke(goalsActions.stage, { goal_id: "COLLECTION" });
  assert.equal(full.selected?.goal_id, "COLLECTION", "the default retains the existing document consumer");
  assert.ok(timelines > 0, "the stage's internal document read reaches the real timeline owner");
  timelines = 0;
  const input = { goal_id: "COLLECTION", projection: "collection" as const };
  const collection = await actions.invoke(goalsActions.stage, input);
  assert.equal(collection.selected, null, "a collection request must not load the selected document");
  assert.equal(timelines, 0, "the stage does not read a timeline and then discard it");
  assert.deepEqual(collection.collection, full.collection);
  assert.deepEqual(collection.presentation_states, full.presentation_states);
  const reads: string[] = [], actionClient = host.actionClient.bind(host);
  t.mock.method(host, "actionClient", (scope: Parameters<typeof actionClient>[0]) => {
    const current = actionClient(scope);
    return { discover: (...args: Parameters<typeof current.discover>) => current.discover(...args),
      invoke(context: ActionCallContext, action: ActionReference, data: unknown) { reads.push(action.capability_id); return current.invoke(context, action, data); } };
  });
  timelines = 0;
  const visible = await fetch(base(scheduled.project_id) + "/api/board/refresh?view=current&goal_id=COLLECTION");
  assert.equal(visible.status, 200);
  assert.match(await visible.text(), /data-goal-event-document/);
  assert.ok(reads.includes(goalsActions.stage.capability_id), "the normal fragment reads through the declared stage owner");
  assert.ok(timelines > 0, "the normal fragment reads the selected document timeline");
  assert.ok(reads.includes("artifacts.subject.embeds"), "the normal fragment reads current artifact ownership too");
  reads.length = 0;
  timelines = 0;
  const response = await fetch(base(scheduled.project_id) + "/api/board/refresh?view=current&projection=collection");
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Collection owner/);
  assert.match(html, /data-tree-scroll/);
  assert.match(html, /data-create-dialog/);
  assert.match(html, /id="molis-work-data"/);
  assert.doesNotMatch(html, /data-document-pane|data-goal-event-document/);
  assert.ok(reads.includes(goalsActions.stage.capability_id), "the collection fragment still reads through the declared stage owner");
  assert.equal(reads.filter(id => id === goalsActions.document.capability_id).length, 0, "the collection fragment never calls the document owner");
  assert.equal(timelines, 0, "neither the stage nor the Host reads the document internally");
  assert.equal(reads.filter(id => id === "artifacts.subject.embeds").length, 0, "a collection fragment does not decorate a hidden document's artifacts");
  await assert.rejects(client.invoke({ ...caller, permissions: [] }, goalsActions.stage, input), (cause: unknown) => cause instanceof ActionError && cause.code === "actions.forbidden");
  await assert.rejects(client.invoke(caller, goalsActions.stage, { projection: "unknown" }));
  const invalid = await fetch(base(scheduled.project_id) + "/api/board/refresh?projection=unknown");
  assert.equal(invalid.status, 400);
});

test("RAC-2510 object reads and finite stage surfaces obey the same owner/read/placement declarations", () => {
  const object = readAction({}, "notes.object");
  const opening = navigator({ stage_data: { action: "notes.snapshot", object_action: "notes.object" }, stage_surfaces: ["workbench", "source-workbench"] });
  assert.equal(manifestProblems(withViews([opening], [readAction(), object])), "");
  for (const invalid of [readAction({}, "notes.other"), readAction({ effect: "local_write" }, "notes.object"),
    { ...object, operation: "command", action: { ...object.action, kind: "operation" } }, readAction({ audiences: ["agent"] }, "notes.object")]) {
    assert.match(manifestProblems(withViews([opening], [readAction(), invalid])), /stage_data.object_action/);
  }
  assert.match(manifestProblems(withViews([opening], [readAction(), object, readAction({}, "notes.object", 2)])), /stage_data.object_action/);
  for (const list of [[], ["source-workbench"], ["workbench", "workbench"], ["workbench", ""], "workbench"]) {
    assert.match(manifestProblems(withViews([navigator({ stage_surfaces: list })])), /stage_surfaces/);
  }
  assert.match(manifestProblems(withViews([navigator({ stage_data: undefined, stage_surfaces: ["workbench"] }), { view_id: "other", title: "Other", slot: "stage" }])), /stage_surfaces.*打开舞台/);
  assert.match(manifestProblems(withViews([navigator({ slot: "settings", stage_data: undefined, stage_surfaces: ["workbench"] })])), /stage_surfaces.*打开舞台/);
});

test("RAC-2508 finite automatic surfaces share one model, skip already drawn pairs and exclude object/fragment main surfaces", () => {
  const manifest = scheduleManifest;
  const calls: string[] = [], data = { owner: "same result" }, model = { data };
  const contribution = { descriptor: { contribution_id: "surface-owner", kind: "embedded" as const, label: "Surface owner", slots: [], surfaces: [
    ...["workbench", "source-workbench", "persisted-detail", "frame-block", "workbench-fragment"].map(surface_id => ({ surface_id, target_slot_id: "workbench.main", format: "declarative-html" })),
    { surface_id: "directory", target_slot_id: "workbench.directory", format: "declarative-html" }, { surface_id: "overlay", target_slot_id: "workbench.overlay", format: "declarative-html" },
  ] }, render(request: { surface: string; model: typeof model }) { assert.equal(request.model.data, data); calls.push(request.surface); return `<div data-surface="${request.surface}"></div>`; } };
  const selected = { ...manifest, ui: { ...manifest.ui, views: [{ view_id: "stage", title: "Stage", slot: "stage" as const, stage_surfaces: ["workbench", "source-workbench"] }] } };
  const result = renderStagePage(contribution, model, "surface-owner", false, undefined, { manifest: selected });
  assert.deepEqual(calls, ["workbench", "source-workbench", "directory", "overlay"]);
  assert.deepEqual(result.surfaces.map(row => row.surface), calls);
  assert.match(result.panels, /data-surface="directory"/); assert.match(result.overlays, /data-surface="overlay"/);
  calls.length = 0;
  renderStagePage(contribution, model, "surface-owner", false, undefined, { manifest: selected, rendered: [{ contribution_id: "surface-owner", surface: "workbench" }] });
  assert.deepEqual(calls, ["source-workbench", "directory", "overlay"]);
  calls.length = 0;
  assert.throws(() => renderStagePage(contribution, model, "surface-owner", false, undefined, { manifest: { ...selected, ui: { ...selected.ui,
    views: [{ ...selected.ui.views[0]!, stage_surfaces: ["workbench", "overlay"] }] } } }), /Stage main surface/);
  assert.deepEqual(calls, [], "an invalid declaration renders nothing");
});
