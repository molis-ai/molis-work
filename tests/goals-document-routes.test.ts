import { pageText } from "./fixtures/page-text.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { seedDemoGoals } from "./fixtures/demo-seed.js";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { openTestHome } from "./fixtures/test-home.js";
import { goalsManifest, goalsReadRouteOf, goalsPageRouteOf, type GoalsReadRoute } from "@molis-ai/molis-work-plugin-goals";
import { matchDeclaredPageRoute } from "@molis-ai/molis-work-plugin-sdk";
import { createGoalsFragmentRenderer, renderGoalsReadRoute, renderGoalsReadRequest, renderGoalsPageRequest, type GoalsReadRenderers } from "@molis-ai/molis-work-plugin-goals/page";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { chinesePagePacks, pageTextForPacks } from "./fixtures/page-text-packs.js";
import { pluginDocument } from "./fixtures/plugin-documents.js";

const packs = chinesePagePacks("goals");
const words = pageTextForPacks("zh", packs);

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

test("Workbench request dispatch rejects invalid requests before reading views or loading Project operations", async t => {
  t.after(installTextForTest({ locale: "zh", packs }));
  const view = { goals: [{ goal: { goal_id: "current" } }], archived_goals: [{ goal: { goal_id: "archived" } }],
    trashed_goals: [{ goal: { goal_id: "trash" } }] };
  let reads = 0, renders = 0;
  const request = (method: string, path: string) => renderGoalsPageRequest(method, matchOf(path),
    () => { reads++; return view; },
    async (input, selection) => { assert.equal(input, view); renders++; return JSON.stringify(selection); });
  // "/decisions" was a Goal-era page of its own (the Inbox opened as a page); it is not a route any more.
  for (const [method, path] of [["POST", "/goals/current"], ["GET", "/unrelated"], ["GET", "/decisions"]]) {
    assert.equal(await request(method, path), null);
  }
  assert.deepEqual(await request("GET", "/goals/%"), { status: 404, error: words("common.error.not-found") });
  assert.equal(reads, 0);
  assert.equal(renders, 0);
  assert.deepEqual(await request("GET", "/goals/missing"), { status: 404, error: words("goals.error.not-found") });
  assert.equal(reads, 1);
  assert.equal(renders, 0, "Missing Goals never load asynchronous page resources");
  for (const [path, goalId, archiveView, trashView] of [
    ["/goals/current", "current", false, false],
    ["/goals/archived", "archived", true, false],
    ["/goals/trash", "trash", false, true],
    ["/archive/goals/trash", "trash", false, true],
    ["/archive", undefined, true, false],
    ["/trash", undefined, false, true],
  ] as const) {
    const result = await request("GET", path);
    assert.ok(result && "html" in result);
    assert.deepEqual(JSON.parse(result.html), { ...(goalId ? { goalId } : {}), archiveView, trashView });
  }
  assert.deepEqual(await request("GET", "/trash/goals/current"), { status: 404, error: words("goals.error.not-found") });
  let ownerLoads = 0;
  const load = () => { ownerLoads++; throw new Error("Owner load"); };
  const create = (): GoalsReadRenderers => { throw new Error("Renderers are created only after the owners load"); };
  const read = (method: string, path: string) => renderGoalsReadRequest(method, matchOf(path), load, create);
  assert.equal(await read("POST", "/api/goals/current/document"), null);
  assert.equal(await read("GET", "/api/board"), null);
  assert.deepEqual(await read("GET", "/api/goals/%/document"), { status: 404, error: words("common.error.not-found") });
  assert.deepEqual(await read("GET", "/api/board/refresh?view=bad"), { status: 400, error: words("goals.error.goal-view") });
  assert.equal(ownerLoads, 0);
  await assert.rejects(read("GET", "/api/board/refresh"), /Owner load/);
  assert.equal(ownerLoads, 1, "Recognized requests propagate provider failures to the existing HTTP error boundary");
});

test("declared route matches decode once, preserve collection/offset boundaries and leave unrelated paths alone", t => {
  t.after(installTextForTest({ locale: "zh", packs }));
  const read = (path: string) => goalsReadRouteOf(matchOf(path));
  assert.deepEqual(read("/api/goals/goal%252Fname/document?view=archive"), { route: { kind: "document", goal_id: "goal%2Fname", collection: "archive" } });
  assert.deepEqual(read("/api/board/refresh?goal_id=%20one%20&view=trash"), { route: { kind: "refresh", goal_id: "one", collection: "trash" } });
  assert.deepEqual(read("/api/board/momentum?goal_id=%20&view=archive"), { route: { kind: "momentum", goal_id: "", collection: "archive" } });
  assert.deepEqual(read("/api/goals/%/document?view=bad"), { status: 404, error: words("common.error.not-found") });
  for (const path of ["/api/goals/one/draft", "/api/goals/one/panels/progress", "/api/goals/one/records", "/api/goals/one/quick-record", "/api/goals/one/record-events", "/api/goals/a/b/document", "/api/goals/one/document/", "/api/board"]) assert.equal(read(path), null, path);
  const page = (path: string) => goalsPageRouteOf(matchOf(path));
  assert.deepEqual(page("/"), { route: { collection: "current" } });
  assert.deepEqual(page("/archive"), { route: { collection: "archive" } });
  assert.deepEqual(page("/trash/goals/a%252Fb"), { route: { collection: "trash", goal_id: "a%2Fb" } });
  assert.deepEqual(page("/goals/%"), { status: 404, error: words("common.error.not-found") });
  for (const path of ["/decisions", "/settings/planning", "/goals/a/b", "/archive/", "/projects/one/goals/a"]) assert.equal(page(path), null, path);
  // RAC-2681: a declared parameter over the limit is refused, never cut; and another plugin's route is not Goals' to read.
  const long = "g".repeat(257);
  assert.deepEqual(page("/goals/" + long), { status: 404, error: words("common.error.not-found") });
  assert.deepEqual(read("/api/goals/" + long + "/document"), { status: 404, error: words("common.error.not-found") });
  assert.deepEqual(read("/api/board/refresh?goal_id=" + long), { status: 400, error: words("common.error.invalid") });
  const other = { plugin_id: "f64208a8-629a-4b23-84e8-8ac6d9331bfc", kind: "page" as const, route_id: "goal-page", params: { goal_id: "a" } };
  assert.equal(goalsPageRouteOf(other), null);
  assert.equal(goalsReadRouteOf({ ...other, route_id: "board-refresh" }), null);
});

test("Workbench routes call only the selected owner with exact inputs and retain empty/missing response semantics", t => {
  t.after(installTextForTest({ locale: "zh", packs }));
  const calls: Array<{ owner: string; args: unknown[] }> = [];
  const owner = (name: string) => (...args: unknown[]) => { calls.push({ owner: name, args }); return "<section>" + name + "</section>"; };
  const renderers: GoalsReadRenderers = { refresh: owner("refresh"), momentum: owner("momentum"), document: owner("document") };
  const cases: [GoalsReadRoute, string, unknown[]][] = [
    [{ kind: "refresh", collection: "trash" }, "refresh", [undefined, "trash", undefined]],
    [{ kind: "refresh", collection: "current", projection: "collection" }, "refresh", [undefined, "current", "collection"]],
    [{ kind: "momentum", collection: "archive", goal_id: "a/b" }, "momentum", ["a/b", "archive"]],
    [{ kind: "document", collection: "trash", goal_id: "a" }, "document", ["a", "trash"]],
  ];
  for (const [route, name, args] of cases) {
    calls.length = 0;
    assert.deepEqual(renderGoalsReadRoute(route, renderers), { status: 200, html: "<section>" + name + "</section>" });
    assert.deepEqual(calls, [{ owner: name, args }]);
  }
  assert.deepEqual(renderGoalsReadRoute({ kind: "refresh", collection: "current" }, { ...renderers, refresh: () => "" }), { status: 200, html: "" });
  assert.deepEqual(renderGoalsReadRoute({ kind: "document", collection: "current", goal_id: "missing" }, { ...renderers, document: () => "" }), { status: 404, error: words("goals.error.not-found"), code: "goals.not_found" });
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
  // A missing Goal's document answers Goals' own code, so the page tells it apart from other 404s (PG094-09).
  const words = pageText("zh");
  const invalid = { code: "actions.input_invalid", text_key: "common.error.invalid" };
  const missing = { code: "actions.missing", text_key: "workbench.web.error.content-missing" };
  const unknownRoute = { code: "actions.missing", text_key: "workbench.project-platform-routes.page-api-not-found" };
  const unknownPage = { code: "actions.missing", text_key: "workbench.project-navigation.page-not-found" };
  const cases: [string, number, { code: string; text_key: string } | null][] = [
    ["/api/board/refresh", 200, null], ["/api/board/momentum", 200, null],
    ["/api/board/refresh?view=bad", 400, invalid],
    ["/api/board/momentum?view=trash", 400, invalid],
    ["/api/goals/V1/document", 200, null],
    ["/api/goals/%/document?view=bad", 404, missing],
    ["/api/goals/V1/document?view=", 400, invalid],
    ["/api/goals/missing/document", 404, { ...missing, code: "goals.not_found" }],
    ["/api/goals/V1/document?offset=-1", 200, null],
    // Outside a project there is no Goals instance to ask since batch 41 (its Home half went with the method library), so the Host's
    // own 404 answers instead of the plugin's.
    ["/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/V1/records", 404, unknownRoute],
    ["/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/V1/quick-record", 404, unknownRoute],
    ["/api/goals/V1/panels/completion", 404, unknownRoute],
    ["/goals/%", 404, unknownPage], ["/archive/goals/%", 404, unknownPage],
    ["/trash/goals/%", 404, unknownPage], ["/goals/missing", 404, missing],
  ];
  for (const [path, expected, error] of cases) {
    const response = await fetchProject(origin + path);
    assert.equal(response.status, expected, path);
    if (error) assert.deepEqual(await response.json(), { ...error, error: words(error.text_key) }, path);
    else {
      assert.match(response.headers.get("content-type") ?? "", /text\/html/);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      const html = await response.text();
      if (path.includes("offset=9007199254740991")) assert.match(html, /data-has-more="false"/);
    }
  }
  const archive = await fetchProject(origin + "/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/CORE/archive", {
    method: "POST",
    headers: { "content-type": "application/json", origin,
      "x-molis-work-control-token": served.controlToken,
      "x-molis-work-idempotency-key": "route-archive-core" },
    body: JSON.stringify({ archived: true, reason: "Verify existing direct URL after archive" }),
  });
  assert.equal(archive.status, 200, await archive.text());
  // RAC-2680/RAC-2682: the declared surface supplies content, and the HTTP host restores exactly one refresh document.
  async function checkRefresh(base: string, projectId: string, collection: "current" | "archive" | "trash", goalId?: string) {
    const response = await globalThis.fetch(`${base}/api/board/refresh?view=${collection}${goalId ? `&goal_id=${goalId}` : ""}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    const html = await response.text();
    // The document carries the page's language (the three-language copy, #2307).
    assert.ok(html.startsWith(`<!doctype html><html lang="zh-CN"><body data-board-view="${collection}">\n    `), html.slice(0, 120));
    assert.ok(html.endsWith("\n  </body></html>"));
    assert.equal((html.match(/<!doctype\b/giu) ?? []).length, 1);
    assert.equal((html.match(/<\/?html\b/giu) ?? []).length, 2);
    assert.equal((html.match(/<\/?body\b/giu) ?? []).length, 2);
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
      const goalsHtml = pluginDocument(html, builtinPluginUuid("goals"));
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
