import { pageText } from "./fixtures/page-text.js";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { seedDemoGoals } from "./fixtures/demo-seed.js";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { openTestHome } from "./fixtures/test-home.js";
import { GOALS_PAGE_ROUTES, goalsManifest, resolveGoalsPageCollection } from "@molis-ai/molis-work-plugin-goals";
import { matchDeclaredPageRoute, pageRouteProblems } from "@molis-ai/molis-work-plugin-sdk";
import { createGoalsFragmentRenderer } from "@molis-ai/molis-work-plugin-goals/page";
import { goalStagePath, readGoalsStage, goalParts, goalsFirstPaint } from "./fixtures/goals-stage.js";
import { testGoalUi } from "./goals-page-mount.js";

const words = pageText("zh", "goals");

/** The Host's match of a request, as the Host makes it: one matcher over the plugins' declared page routes (T-116). */
const matchOf = (path: string) => { const url = new URL(path, "http://fixture.test"); return matchDeclaredPageRoute([goalsManifest], url.pathname, url.searchParams); };

test("fragment composition selects the correct owner and preserves collection restrictions, context and prefix behavior", () => {
  const goal = (goal_id: string, archived_at: string | null = null, trashed_at: string | null = null) =>
    ({ goal: { goal_id, archived_at, trashed_at } });
  const current = goal("same"), archived = goal("same", "date"), trash = goal("same", null, "date");
  const view = { goals: [current, goal("stale", "date")], archived_goals: [archived], trashed_goals: [trash], route_prefix: "/projects/project%2Fid" };
  const calls: { owner: string; args: unknown[] }[] = [];
  const render = (owner: string) => (...args: unknown[]) => { calls.push({ owner, args }); return owner; };
  const fragments = createGoalsFragmentRenderer<typeof current, typeof view>({
    document: render("document"), trash: render("trash"), momentum: render("momentum"),
    prefixLinks: (html, prefix) => { calls.push({ owner: "prefix", args: [html, prefix] }); return prefix + html; },
  });
  const check = (action: () => unknown, name: string, args: unknown[], prefixed = true) => {
    calls.length = 0;
    assert.equal(action(), prefixed ? view.route_prefix + name : name);
    assert.deepEqual(calls, [{ owner: name, args }, ...(prefixed ? [{ owner: "prefix", args: [name, view.route_prefix] }] : [])]);
  };
  check(() => fragments.renderGoalDocumentFragment(view, "same"), "document", [current, view]);
  check(() => fragments.renderGoalDocumentFragment(view, "same", "archive"), "document", [archived, view]);
  check(() => fragments.renderGoalDocumentFragment(view, "same", "trash"), "trash", [trash]);
  check(() => fragments.renderMolisWorkMomentumFragment(view, "same", "archive"), "momentum", [view, "same", view.archived_goals]);
  calls.length = 0;
  for (const action of [
    () => fragments.renderGoalDocumentFragment(view, "missing"),
    () => fragments.renderMolisWorkMomentumFragment(view, "same", "trash"),
  ]) assert.equal(action(), null);
  assert.deepEqual(calls, [], "Rejected surfaces do not invoke an owner or prefixer");
});

test("the six public deep links decode once and never accept data read parameters", () => {
  assert.deepEqual(goalsManifest.ui.page_routes, GOALS_PAGE_ROUTES);
  assert.deepEqual(pageRouteProblems(goalsManifest), []);
  assert.equal(goalsManifest.ui.page_routes?.length, 6);
  assert.deepEqual(matchOf("/")?.params, { collection: "current" });
  assert.deepEqual(matchOf("/archive")?.params, { collection: "archive" });
  assert.deepEqual(matchOf("/trash/goals/a%252Fb")?.params, { collection: "trash", goal_id: "a%2Fb" });
  assert.deepEqual(matchOf("/goals/real?view=trash&route_kind=refresh&projection=collection&goal_id=other")?.params,
    { collection: "current", goal_id: "real" });
  for (const path of ["/goals/%", "/goals/" + "g".repeat(257)]) assert.ok(matchOf(path)?.rejected, path);
  for (const path of ["/decisions", "/settings/planning", "/goals/a/b", "/archive/", "/projects/one/goals/a",
    "/api/board/refresh", "/api/board/momentum", "/api/goals/a/document", goalStagePath]) {
    assert.equal(matchOf(path), null, path);
  }
  // RAC-2683: every built-in plugin's declared route uniquely matches its own plugin_uuid and route_id.
  const manifests = PAGE_REGISTRATIONS.map(entry => entry.manifest);
  let checked = 0;
  for (const manifest of manifests) {
    for (const route of manifest.ui.page_routes ?? []) {
      const path = route.path.replace(/:[a-z0-9_]+/gu, "x");
      const found = matchDeclaredPageRoute(manifests, path, new URLSearchParams());
      assert.deepEqual([found?.plugin_id, found?.route_id], [manifest.plugin_uuid, route.route_id], `${manifest.plugin_uuid} ${route.route_id} ${path}`);
      checked++;
    }
  }
  assert.ok(checked >= GOALS_PAGE_ROUTES.length);
});

testGoalUi("a direct Goal follows its actual collection and cannot be selected from a different one", () => {
  const item = (goal_id: string) => ({ goal: { goal_id } });
  const view = { goals: [item("current")], archived_goals: [item("archived")], trashed_goals: [item("trash")] };
  for (const [collection, goal_id, expected] of [
    ["current", "current", "current"], ["current", "archived", "archive"],
    ["current", "trash", "trash"], ["archive", "trash", "trash"],
    ["archive", undefined, "archive"], ["trash", undefined, "trash"],
  ] as const) {
    const input = { collection, ...(goal_id ? { goal_id } : {}) };
    assert.deepEqual(resolveGoalsPageCollection(input, view), { route: { ...input, collection: expected } });
  }
  assert.deepEqual(resolveGoalsPageCollection({ collection: "current", goal_id: "missing" }, view), { status: 404, error: words("goals.error.not-found") });
  assert.deepEqual(resolveGoalsPageCollection({ collection: "trash", goal_id: "current" }, view), { status: 404, error: words("goals.error.not-found") });
});

test("Goal document HTTP routes retain bad-encoding, collection, offset, missing-content and response-header behavior", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: "Document routes", actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); return created; });
  const DEMO_PROJECT_ID = project.project_id;
  await seedDemoGoals(project.database_path, DEMO_PROJECT_ID);
  const origin = served.origin;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix.
  const projectOrigin = `${origin}/projects/${encodeURIComponent(DEMO_PROJECT_ID)}`;
  const fetchProject = (path: string, init?: RequestInit) => globalThis.fetch(path.startsWith(origin) ? projectOrigin + path.slice(origin.length) : path, init);
  const read = (input: Record<string, string>) => readGoalsStage(projectOrigin, input);
  for (const [input, error] of [
    [{ route_kind: "refresh", view: "bad" }, { status: 400, error: words("goals.error.goal-view") }],
    [{ route_kind: "momentum", view: "trash" }, { status: 400, error: words("goals.error.progress-view") }],
    [{ route_kind: "document", view: "", goal_id: "V1" }, { status: 400, error: words("goals.error.goal-view") }],
    [{ route_kind: "document", goal_id: "missing" }, { status: 404, error: words("goals.error.not-found"), code: "goals.not_found" }],
  ] as const) {
    const result = await read(input);
    assert.deepEqual(result.data?.route_error, error);
    assert.equal(result.data?.selected, null);
    assert.equal(result.data?.artifact_subject_id, null);
    assert.equal(result.data?.presentation, undefined);
    assert.throws(() => goalParts(result, DEMO_PROJECT_ID, "Document routes"), { ...error, message: error.error });
  }
  for (const query of ["route_kind=refresh&view=current&view=archive", "route_kind=document&goal_id=V1&offset=-1", "projection=unknown",
    "goal_id=V1&authority=other", "route_kind=document&project_id=other", "goal_id=" + "g".repeat(257)]) {
    const response = await fetch(projectOrigin + goalStagePath + "?" + query);
    assert.equal(response.status, 400, query);
  }
  // Non-API writes stop at the local control boundary. The stage API only accepts GET.
  for (const [path, status] of [["/goals/V1", 403], [goalStagePath, 404]] as const) {
    const response = await fetchProject(origin + path, {
      method: "POST",
      headers: { "content-type": "application/json", origin, "x-molis-work-control-token": served.controlToken,
        "x-molis-work-idempotency-key": "refuse-page-write" },
      body: "{}",
    });
    assert.equal(response.status, status, path);
  }
  const document = await read({ route_kind: "document", goal_id: "V1" });
  assert.match(goalParts(document, DEMO_PROJECT_ID, "Document routes").document()!, /data-goal-view="V1"/);
  const momentum = await read({ route_kind: "momentum" });
  assert.equal(momentum.data?.selected, null);
  assert.match(goalParts(momentum, DEMO_PROJECT_ID, "Document routes").momentum()!, /data-goal-momentum/);
  const compact = await read({ route_kind: "refresh", projection: "collection" });
  assert.equal(compact.data?.selected, null);
  const list = goalParts(compact, DEMO_PROJECT_ID, "Document routes").refresh();
  assert.match(list, /data-tree-scroll/);
  assert.doesNotMatch(list, /data-document-pane|data-goal-view=/);
  for (const path of ["/api/board/refresh", "/api/board/momentum", "/api/goals/V1/document", "/api/goals/%/document?view=bad"]) {
    assert.equal((await fetchProject(origin + path)).status, 404, path);
  }
  const missing = { code: "actions.missing", text_key: "workbench.web.error.content-missing" };
  const unknownRoute = { code: "actions.missing", text_key: "workbench.project-platform-routes.page-api-not-found" };
  const unknownPage = { code: "actions.missing", text_key: "workbench.project-navigation.page-not-found" };
  const cases: [string, number, { code: string; text_key: string }][] = [
    ["/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/V1/records", 404, unknownRoute],
    ["/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/V1/quick-record", 404, unknownRoute],
    ["/api/goals/V1/panels/completion", 404, unknownRoute],
    ["/goals/%", 404, unknownPage], ["/archive/goals/%", 404, unknownPage],
    ["/trash/goals/%", 404, unknownPage], ["/goals/missing", 404, missing],
  ];
  for (const [path, expected, error] of cases) {
    const response = await fetchProject(origin + path);
    assert.equal(response.status, expected, path);
    assert.deepEqual(await response.json(), { ...error, error: words(error.text_key) }, path);
  }
  const archive = await fetchProject(origin + "/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/CORE/archive", {
    method: "POST",
    headers: { "content-type": "application/json", origin,
      "x-molis-work-control-token": served.controlToken,
      "x-molis-work-idempotency-key": "route-archive-core" },
    body: JSON.stringify({ archived: true, reason: "Verify existing direct URL after archive" }),
  });
  assert.equal(archive.status, 200, await archive.text());
  // RAC-2680/RAC-2682: returning from the stage read draws just the requested content in the browser.
  async function checkRefresh(base: string, projectId: string, collection: "current" | "archive" | "trash", goalId?: string) {
    const page = await readGoalsStage(base, { route_kind: "refresh", view: collection, ...(goalId ? { goal_id: goalId } : {}) });
    assert.equal(page.data?.selection, collection);
    assert.equal(page.data?.presentation, undefined);
    const html = goalParts(page, projectId, "Document routes").refresh();
    assert.doesNotMatch(html, /<(?:!doctype\b|\/?(?:html|head|body)\b)/iu);
    assert.match(html, /data-refresh-tree-chrome/u);
    assert.match(html, new RegExp(String.raw`<section data-document-pane><section data-goal-surface data-work-surface="${builtinPluginUuid("goals")}">`, "u"));
    assert.match(html, /<dialog[^>]+data-create-dialog/u);
    const data = html.match(/<script id="molis-work-data" type="application\/json">([\s\S]*?)<\/script>/u);
    assert.ok(data);
    assert.equal((JSON.parse(data[1]!) as { project: { project_id: string } | null }).project?.project_id, projectId);
    assert.doesNotMatch(html, /href="\/(?:goals|archive|trash)(?:\/|["?])/u, "local links retain the project prefix");
    if (goalId) assert.match(html, new RegExp('data-goal-view="' + goalId + '"', "u"));
    else assert.doesNotMatch(html, /data-goal-view=/u, "an empty collection has no selected document");
  }
  const beforeReads = await (await fetchProject(origin + "/api/board")).json();
  for (const [collection, goalId] of [["current", "V1"], ["archive", "CORE"], ["trash", "AUTO-CONNECT"]] as const) {
    await checkRefresh(projectOrigin, DEMO_PROJECT_ID, collection, goalId);
  }
  for (const path of ["/goals/CORE", "/archive/goals/CORE", "/archive", "/trash"]) {
    const response = await fetchProject(origin + path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.match(response.headers.get("content-security-policy") ?? "", /default-src/);
    const html = await response.text();
    if (path.endsWith("/CORE")) {
      const page = await read({ goal_id: "CORE", collection: path.startsWith("/archive") ? "archive" : "current" });
      assert.equal(page.data?.presentation?.collection, "archive");
      assert.equal(page.data?.presentation?.open_stage, true);
      assert.equal(page.data?.presentation?.address_item?.view, "work");
      const goalsHtml = goalsFirstPaint(page, DEMO_PROJECT_ID, "Document routes").html;
      assert.match(html, /data-board-view="archive"/);
      assert.match(goalsHtml, /data-goal-view="CORE"/);
      assert.doesNotMatch(goalsHtml, /data-draft-form/);
    }
  }
  assert.equal((await fetchProject(origin + "/decisions")).status, 404, "the Goal-era /decisions page is gone");
  const wrongCollection = await fetchProject(origin + "/trash/goals/CORE");
  assert.equal(wrongCollection.status, 404);
  assert.deepEqual(await wrongCollection.json(), { ...missing, error: words(missing.text_key) });
  assert.deepEqual(await (await fetchProject(origin + "/api/board")).json(), beforeReads);
  const empty = await served.createProject("Refresh without a selection", [builtinPluginUuid("goals")]);
  const emptyOrigin = `${origin}/projects/${empty.project_id}`;
  const emptyBefore = await (await globalThis.fetch(emptyOrigin + "/api/board")).json();
  for (const collection of ["current", "archive", "trash"] as const) await checkRefresh(emptyOrigin, empty.project_id, collection);
  assert.deepEqual(await (await globalThis.fetch(emptyOrigin + "/api/board")).json(), emptyBefore);
});
