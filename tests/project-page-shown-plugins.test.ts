import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";
// W5-02 PR-B: which plugins a project's page shows is the Host's fact, read per request from the project's Catalog (enabled, minus
// hidden), and the page, its refresh and its fragments read that one view. A Goal's 「加输入」 lists a
// 「新建」 button for each plugin the page shows that declares one, so the Pages button is where a hidden Pages would leak back in.
import assert from "node:assert/strict";
import test from "node:test";
import { goalParts, readGoalsStage } from "./fixtures/goals-stage.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

const PAGES_CREATE = 'data-placement-create="pages"';

test("RAC-712 a project that hid Pages has no Pages create button in its page, refresh or document fragment; shown again, it has it in all three", { timeout: 60_000 }, async t => {
  const { origin, request, project } = await serveHomeRuntime(t), current = await project("Shown plugins", ["goals", "pages"].map(builtinPluginUuid));
  const prefix = `/projects/${encodeURIComponent(current.project_id)}`;
  const created = await request(`${prefix}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals`, { method: "POST", body: { title: "Shown plugins goal", idempotency_key: "shown-plugins-goal" } });
  assert.equal(created.status, 201, await created.clone().text());
  const goalId = (await created.json() as { goal: { goal_id: string } }).goal.goal_id;
  const html = async (path: string) => {
    const response = await request(prefix + path);
    const body = await response.text();
    assert.equal(response.status, 200, `${path}: ${body.slice(0, 200)}`);
    return body;
  };
  const read = async (route_kind: "document" | "refresh") => {
    const page = await readGoalsStage(origin + prefix, { route_kind, goal_id: goalId, view: "current" });
    const html = goalParts(page, current.project_id, "Shown plugins")[route_kind]();
    assert.ok(html);
    return html;
  };
  const surfaces = async () => ({
    page: await html(`/goals/${encodeURIComponent(goalId)}`),
    refresh: await read("refresh"),
    document: await read("document"),
  });
  const withPages = (all: { page: string; refresh: string; document: string }) => ({
    // Post-SLIM-06 6B, Goals' document renders in a deferred srcdoc surface; the project shell reflects shown plugins via its plugin rail/strip entries.
    page: all.page.includes(`data-work-surface-open="${builtinPluginUuid("pages")}"`),
    refresh: all.refresh.includes(PAGES_CREATE),
    document: all.document.includes(PAGES_CREATE),
  });

  assert.deepEqual(withPages(await surfaces()), { page: true, refresh: true, document: true }, "the project enables Pages, so its page shows it");

  const hidden = await request(`/api/settings/projects/${encodeURIComponent(current.project_id)}/plugins`, { method: "DELETE", body: { plugin_id: builtinPluginUuid("pages"), expected_revision: await projectPluginRevisionAt(origin, current.project_id) } });
  assert.equal(hidden.status, 200, await hidden.clone().text());
  assert.deepEqual(withPages(await surfaces()), { page: false, refresh: false, document: false }, "hidden, it is gone from every surface the view draws");

  const shown = await request(`/api/settings/projects/${encodeURIComponent(current.project_id)}/plugins`, { method: "POST", body: { plugin_id: builtinPluginUuid("pages"), expected_revision: await projectPluginRevisionAt(origin, current.project_id) } });
  assert.equal(shown.status, 200, await shown.clone().text());
  assert.deepEqual(withPages(await surfaces()), { page: true, refresh: true, document: true }, "shown again, every surface has it");
});
