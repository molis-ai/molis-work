import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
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
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { stageOpeningView, stageDataAction, renderStagePage } from "@molis-ai/molis-work-app-workbench";
import { goalParts, goalStagePath, readGoalsStage } from "./fixtures/goals-stage.js";
import { scheduleActions, scheduleManifest, type ScheduleItem } from "@molis-ai/molis-work-plugin-schedule";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { MolisWorkLocalHost, resolveWebControlToken } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { DECLARATION_PLUGIN_ID, declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";
import { homeProbe } from "./fixtures/home-runtime.js";

type Part = Record<string, unknown>;

const readAction = (over: Part = {}, id = "notes.snapshot") => ({ capability_id: id, operation: "query", action: {
  title: "读取", description: "读取舞台的数据", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [],
  input_schema: { type: "object" }, output_schema: { type: "object" }, ...over } });
/** A Manifest whose views are `views`, each drawn by its own contribution, with `actions` as its own actions. */
const withViews = (views: Part[], actions: unknown[] = [readAction()]) => declarationManifest({ actions,
  ui: { contributions: views.map(view => `${DECLARATION_PLUGIN_ID}.${String(view.view_id)}`), views } });
const navigator = (over: Part = {}): Part => ({ view_id: "main", slot: "navigator", title: "Main", icon: "note", stage_data: { action: "notes.snapshot" }, ...over });
const NO_ACTION = "View main stage_data references notes.snapshot, which is not a read-only user query in this Manifest";

const DECLARATION_RULES: ReadonlyArray<{ rule: string; manifest: Record<string, unknown>; expected: string }> = [
  { rule: "the navigator view that opens the stage names a read of its own for the person", manifest: withViews([navigator()]), expected: "" },
  { rule: "the stage view names it while a navigator lists the plugin", manifest: withViews([navigator({ stage_data: undefined }), { view_id: "board", slot: "stage", title: "Board", stage_data: { action: "notes.snapshot" } }]), expected: "" },
  { rule: "a navigator view that does not open the stage", manifest: withViews([navigator(), { view_id: "board", slot: "stage", title: "Board" }]),
    expected: "View main stage_data is only allowed on the stage-opening view (board)" },
  { rule: "a second navigator view", manifest: withViews([navigator({ stage_data: undefined }), navigator({ view_id: "more" })]),
    expected: "View more stage_data is only allowed on the stage-opening view (main)" },
  { rule: "a settings view", manifest: withViews([navigator({ slot: "settings" })]), expected: "View main stage_data is only allowed on stage or navigator views" },
  { rule: "a side view", manifest: withViews([navigator({ slot: "side" })]), expected: "View main stage_data is only allowed on stage or navigator views" },
  { rule: "stage_data without an action", manifest: withViews([navigator({ stage_data: {} })]), expected: "View main stage_data must declare action" },
  { rule: "stage_data that is not an object", manifest: withViews([navigator({ stage_data: "notes.snapshot" })]), expected: "View main stage_data must declare action" },
  { rule: "another plugin's action", manifest: withViews([navigator({ stage_data: { action: "schedule.tasks.list" } })]),
    expected: "View main stage_data references schedule.tasks.list, which is not a read-only user query in this Manifest" },
  { rule: "a command", manifest: withViews([navigator()], [{ ...readAction(), operation: "command", action: { ...readAction().action, kind: "operation" } }]),
    expected: `Action notes.snapshot cannot declare command with effect "read" (read-only actions must be declared as query)；${NO_ACTION}` },
  { rule: "a query that writes", manifest: withViews([navigator()], [readAction({ effect: "local_write" })]), expected: NO_ACTION },
  { rule: "an action that is not for the person", manifest: withViews([navigator()], [readAction({ audiences: ["workflow", "agent"] })]), expected: NO_ACTION },
  { rule: "an action declared twice", manifest: withViews([navigator()], [readAction(), readAction({}, "notes.snapshot")]), expected: `Duplicate action: notes.snapshot；${NO_ACTION}` },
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
});

test("RAC-2500 each stage read resolves to the owner's declared user query", () => {
  for (const { manifest } of PAGE_REGISTRATIONS) {
    const name = stageOpeningView(manifest)?.stage_data?.action;
    const read = stageDataAction(manifest);
    if (!name) {
      assert.equal(read, undefined, manifest.plugin_uuid);
      continue;
    }
    assert.ok(read && manifest.actions?.includes(read), manifest.plugin_uuid);
    assert.equal(read.capability_id, name);
    assert.equal(read.operation, "query");
    assert.equal(read.action.effect, "read");
    assert.ok(read.action.audiences.includes("user"));
  }
});

/** A binder that records the action each stage read is bound for, and answers through `answer`. */
/**
 * A Home with two projects, one showing Schedule and one not, served by the real web server over a real local Host; `actions` writes
 * Schedule's tasks as a person who may. Everything is closed and removed after the test.
 */
async function servedHome(t: TestContext, options: NonNullable<ConstructorParameters<typeof MolisWorkLocalHost>[0]> = {}) {
  const home = await mkdtemp(join(tmpdir(), "stage-data-"));
  const { scheduled, bare } = await withMolisWorkProjectCatalog({ homeDirectory: home }, async catalog => {
    const make = async (name: string) => { const { project_id } = await catalog.createProject({ display_name: name, actor_id: "test" }); catalog.addProjectPlugin({ project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); return project_id; };
    const scheduledId = await make("有 Schedule"), bareId = await make("没有 Schedule");
    if (!catalog.listProjectPlugins(scheduledId).includes(builtinPluginUuid("schedule"))) catalog.addProjectPlugin({ project_id: scheduledId, plugin_id: builtinPluginUuid("schedule"), actor_id: "test" });
    if (catalog.listProjectPlugins(bareId).includes(builtinPluginUuid("schedule"))) catalog.removeProjectPlugin({ project_id: bareId, plugin_id: builtinPluginUuid("schedule"), actor_id: "test" });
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

async function schedulePage(response: Response) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const { page: { data } } = await response.json() as { page: { data: { items: ScheduleItem[] } } };
  return { titles: data.items.map(item => item.title).sort(), body: JSON.stringify(data) };
}

test("RAC-2501 RAC-2502 RAC-2503 the page and its redraw take Schedule's stage from its own read; a plugin the project does not show, or one without a stage read, has no redraw", { timeout: 60_000 }, async t => {
  const { scheduled, bare, actions, base } = await servedHome(t);
  await actions.invoke(scheduleActions.create, { title: "Morning digest", instructions: "Read the news", at: new Date(Date.now() + 86_400_000).toISOString() });

  // RAC-2501: loading the shell carries no task data. The first visible page reads it once.
  const page = await fetch(`${base(scheduled.project_id)}/`);
  assert.equal(page.status, 200);
  assert.doesNotMatch(await page.text(), /Morning digest/);
  const initial = await schedulePage(await fetch(`${base(scheduled.project_id)}/api/stage/${builtinPluginUuid("schedule")}`));
  assert.deepEqual(initial.titles, ["Morning digest"]);
  assert.match(initial.body, /Morning digest/);

  // RAC-2502: the stage is drawn again in place, from a fresh read: a task made after the page shows up in the redraw.
  await actions.invoke(scheduleActions.create, { title: "Evening review", instructions: "Close the day", at: new Date(Date.now() + 86_400_000).toISOString() });
  const redraw = await fetch(`${base(scheduled.project_id)}/api/stage/${builtinPluginUuid("schedule")}`);
  const { titles, body: html } = await schedulePage(redraw);
  assert.deepEqual(titles, ["Evening review", "Morning digest"]);
  assert.match(html, /Morning digest/);
  assert.match(html, /Evening review/);

  // RAC-2503: a project that does not show Schedule is refused before anything is drawn or read.
  const refused = await fetch(`${base(bare.project_id)}/api/stage/${builtinPluginUuid("schedule")}`);
  assert.equal(refused.status, 403);
  assert.partialDeepStrictEqual(await refused.json(), { code: "actions.plugin_disabled", text_key: "common.error.plugin-disabled" });
  // A plugin whose stage declares no read, or a path below a plugin, is not this route's: the page has no such redraw.
  for (const path of [`/api/stage/${builtinPluginUuid("pages")}`, `/api/stage/${builtinPluginUuid("schedule")}/tasks`, "/api/stage/no-such-plugin"]) {
    const response = await fetch(base(scheduled.project_id) + path);
    assert.notEqual(response.status, 200, path);
    assert.doesNotMatch(await response.text(), /Morning digest/, path);
  }
});

// T402 accepted internal-read mode preserves the external single entrance and gives its handler only the same person's
// precise owner references and the other providers' reads the permission service lets the owner reach (batch 113 P 0b), with effect
// execution refused. The unchanged default binder is checked in local-web-actions.
test("RAC-2505 the page and redraw keep the person, owner references, read-only effects and current authority checks", { timeout: 60_000 }, async t => {
  const { host, scheduled, actions, base } = await servedHome(t);
  await actions.invoke(scheduleActions.create, { title: "Morning digest", instructions: "Read the news", at: new Date(Date.now() + 86_400_000).toISOString() });
  const callers: ActionCallContext[] = [], actionClient = MolisWorkLocalHost.prototype.actionClient;
  t.mock.method(host, "actionClient", (reference: Parameters<typeof actionClient>[0]) => {
    const client = actionClient.call(host, reference);
    return { discover: (context: ActionCallContext) => client.discover(context), invoke(context: ActionCallContext, action: ActionReference, input: unknown) {
      if (action.capability_id === scheduleActions.list.capability_id) callers.push(context);
      return client.invoke(context, action, input);
    } };
  });
  const shell = await fetch(base(scheduled.project_id) + "/");
  assert.equal(shell.status, 200);
  await shell.body?.cancel();
  assert.equal(callers.length, 0, "no background stage read for a hidden page");
  for (const path of [`/api/stage/${builtinPluginUuid("schedule")}`, `/api/stage/${builtinPluginUuid("schedule")}?`]) {
    callers.length = 0;
    const response = await fetch(base(scheduled.project_id) + path);
    assert.equal(response.status, 200, path);
    assert.match((await schedulePage(response)).body, /Morning digest/, path);
    assert.equal(callers.length, 1, `${path}: the stage read is called once`);
    const [caller] = callers;
    assert.deepEqual([caller!.actor_id, caller!.audience, caller!.project_id], [LOCAL_PERSON_ACTOR_ID, "user", scheduled.project_id], path);
    assert.ok(scheduleActions.list.action.permissions.every(permission => caller!.permissions.includes(permission)), path);
    assert.deepEqual(caller!.allowed_effects, ["read"], `${path}: an internal read cannot execute writes or paid queries`);
    assert.equal(caller!.query_only, undefined, `${path}: promotion metadata may remain visible`);
    const own = new Set(scheduleManifest.actions!.map(action => `${action.capability_id}`));
    const provider = caller!.allowed_actions!.find(reference => reference.capability_id === scheduleActions.list.capability_id)!.provider_id;
    assert.ok(caller!.allowed_actions!.every(reference => own.has(`${reference.capability_id}`) || reference.provider_id !== provider),
      `${path}: another provider's read is the permission service's to let through, never Schedule's own under another name`);
    assert.ok(provider && caller!.allowed_actions!.filter(reference => own.has(`${reference.capability_id}`)).every(reference => reference.provider_id === provider), `${path}: own references stay on the selected provider`);
    assert.equal(typeof caller!.validate_authority, "function", `${path}: the installation's grant is still checked per call`);
  }
});


test("QEA-94 a Goal refresh reads its owner without rereading another shown plugin's stage", { timeout: 60_000 }, async t => {
  // The probe runs in the project's partition (batch 109-3: no Home runtime runs an ordinary plugin).
  const probe = homeProbe("fragmentcreate", undefined, "project"), contribution_id = `${probe.id}.stage`, start = probe.definition.start;
  probe.definition.manifest = { ...probe.definition.manifest, ui: { contributions: [contribution_id], views: [{ view_id: "notes", slot: "navigator", title: "Fragment notes", contribution_id,
    creates: { station: "fragment-notes", title: "Fragment note" } } as never] } };
  probe.definition.start = async context => ({ ...await start(context), views: [{ descriptor: { contribution_id, kind: "embedded", label: "Fragment notes", slots: [],
    surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }] } }] });
  const { host, scheduled, actions, base } = await servedHome(t, { pluginFixtures: { project: [probe.definition] } });
  // A Host fixture runs in every partition without being added to the project. A project offers a view's `creates` only for a plugin it
  // shows, and a fixture cannot be added to it, so the creation entry the Home fixture contributed is not asserted here any more (batch
  // 109-3); `project-page-shown-plugins` and `work-placement-plugins.e2e` cover a shown plugin's creation entry.
  await actions.invoke(scheduleActions.create, { title: "Unrelated stage", instructions: "Keep the actual Schedule consumer", at: new Date(Date.now() + 86_400_000).toISOString() });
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
  assert.doesNotMatch(await page.text(), /Unrelated stage/);
  assert.equal(calls.filter(id => id === scheduleActions.list.capability_id).length, 0, "the hidden stage is not read");
  const visible = await schedulePage(await fetch(base(scheduled.project_id) + "/api/stage/" + builtinPluginUuid("schedule")));
  assert.match(visible.body, /Unrelated stage/);
  assert.equal(calls.filter(id => id === scheduleActions.list.capability_id).length, 1, "reading the visible stage calls its owner");
  const reference = molisWorkHostProjectReference({ databasePath: scheduled.database_path, projectId: scheduled.project_id });
  await host.actionClient(reference).invoke({ actor_id: "person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: reference.project_id, permissions: ["goals:read", "goals:write"] },
    goalsActions.create, { goal_id: "FRAGMENT", title: "Actual Goal owner", outcome: "Read current owner facts", idempotency_key: "fragment-goal" });
  for (const path of ["refresh", "document", "momentum"] as const) {
    calls.length = 0;
    const page = await readGoalsStage(base(scheduled.project_id), { route_kind: path, view: "current", goal_id: "FRAGMENT" });
    const html = goalParts(page, scheduled.project_id, scheduled.display_name)[path]();
    assert.ok(html);
    if (path === "refresh") assert.match(html, /id="molis-work-data"/);
    if (path !== "momentum") assert.match(html, /Actual Goal owner/);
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
  const board = await readGoalsStage(base(scheduled.project_id));
  assert.deepEqual(board.data?.collection, full.collection);
  assert.equal(board.data?.selected, null);
  assert.equal(timelines, 0, "the board has no open document, so its first read needs no timeline");
  assert.equal(reads.includes("artifacts.subject.embeds"), false, "the board does not read a hidden Goal's versions");
  reads.length = 0;
  const visible = await readGoalsStage(base(scheduled.project_id), { route_kind: "refresh", view: "current", goal_id: "COLLECTION" });
  assert.match(goalParts(visible, scheduled.project_id, scheduled.display_name).refresh(), /data-goal-event-document/);
  assert.ok(reads.includes(goalsActions.stage.capability_id), "the normal fragment reads through the declared stage owner");
  assert.ok(timelines > 0, "the normal fragment reads the selected document timeline");
  assert.ok(reads.includes("artifacts.subject.embeds"), "the normal fragment reads current artifact ownership too");
  reads.length = 0;
  timelines = 0;
  const response = await readGoalsStage(base(scheduled.project_id), { route_kind: "refresh", view: "current", projection: "collection" });
  assert.equal(response.data?.selected, null);
  const html = goalParts(response, scheduled.project_id, scheduled.display_name).refresh();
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
  await assert.rejects(client.invoke(caller, goalsActions.stage, { projection: "unknown" }), { code: "actions.input_invalid" });
  const invalid = await fetch(base(scheduled.project_id) + goalStagePath + "?route_kind=refresh&projection=unknown");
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
  assert.match(manifestProblems(withViews([opening], [readAction(), object, readAction({}, "notes.object")])), /stage_data.object_action/);
  for (const list of [[], ["source-workbench"], ["workbench", "workbench"], ["workbench", ""], "workbench"]) {
    assert.match(manifestProblems(withViews([navigator({ stage_surfaces: list })])), /stage_surfaces/);
  }
  assert.match(manifestProblems(withViews([navigator({ stage_data: undefined, stage_surfaces: ["workbench"] }), { view_id: "other", title: "Other", slot: "stage" }])), /stage_surfaces.*stage-opening view/);
  assert.match(manifestProblems(withViews([navigator({ slot: "settings", stage_data: undefined, stage_surfaces: ["workbench"] })])), /stage_surfaces.*(?:stage-opening view|stage or navigator)/);
});

test("RAC-2508 finite automatic surfaces use only descriptors, skip already drawn pairs and exclude object/fragment main surfaces", () => {
  const manifest = scheduleManifest;
  const contribution = { descriptor: { contribution_id: "surface-owner", kind: "embedded" as const, label: "Surface owner", slots: [], surfaces: [
    ...["workbench", "source-workbench", "persisted-detail", "frame-block", "workbench-fragment"].map(surface_id => ({ surface_id, target_slot_id: "workbench.main", format: "declarative-html" })),
    { surface_id: "overlay", target_slot_id: "workbench.overlay", format: "declarative-html" },
  ] }, get render(): never { return assert.fail("a surface must not be drawn on the host"); } } as const;
  const selected = { ...manifest, ui: { ...manifest.ui, views: [{ view_id: "stage", title: "Stage", slot: "stage" as const, stage_surfaces: ["workbench", "source-workbench"] }] } };
  const result = renderStagePage(selected, contribution, { projection: "/projects/fixture/plugins/selected?frame=workbench" });
  assert.deepEqual(result.surfaces.map(row => row.surface), ["workbench", "source-workbench"]);
  const remaining = renderStagePage(selected, contribution, { projection: "/projects/fixture/plugins/selected?frame=workbench", rendered: [{ contribution_id: "surface-owner", surface: "workbench" }] });
  assert.deepEqual(remaining.surfaces.map(row => row.surface), ["source-workbench"]);
  assert.throws(() => renderStagePage({ ...selected, ui: { ...selected.ui,
    views: [{ ...selected.ui.views[0]!, stage_surfaces: ["workbench", "overlay"] }] } }, contribution, { projection: "/projects/fixture/plugins/selected?frame=workbench" }), /Stage main surface/);
});
