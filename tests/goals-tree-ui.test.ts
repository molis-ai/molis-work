import { pagePluginDirectory } from "@molis-ai/molis-work-app-local-host/testing";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { releasePage } from "./fixtures/release-pages.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { createWorkbenchUiHost, pluginWorkbenchPacks, renderPluginRail } from "@molis-ai/molis-work-app-workbench";
import { isDirectoryListSource } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { goalsRenderers, testGoalUi as test, withGoalLocale } from "./goals-page-mount.js";
import { buildGoalCollectionModel, buildGoalsNavigationItems, goalsManifest, goalTreeCreatorHue, goalTreeCreatorInitial, type GoalsNavigationItem, type GoalsTreeItem, type GoalsTreeView } from "@molis-ai/molis-work-plugin-goals";
import type { GoalRelationRecord } from "@molis-ai/molis-work-plugin-goals/contract";
import { icon, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { GOAL_DISPLAY_STATUSES } from "@molis-ai/molis-work-plugin-goals";

const escapeHtml = (value: unknown) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const renderer = goalsRenderers.tree({ translate: t.text, escapeHtml, icon,
  renderStatus: status => `<span>${status}</span>`, renderActionStatus: status => `<span>${status}</span>`,
  renderVisibleGoalStatus: item => `<span>${item.display_status}</span>`, displayStatuses: GOAL_DISPLAY_STATUSES });
const item = (id: string, title = id, acceptedBy?: string): GoalsTreeItem => ({
  goal: { goal_id: id, title, priority: 1, created_at: "2026-09-05", fulfillment_state: "unmet", acceptance_criteria: [], ...(acceptedBy ? { accepted_by: acceptedBy } : {}) },
  status: "execution_pending", display_status: "continue", relations: [] });
const relation = (id: string, type: GoalRelationRecord["type"], from: string, to: string): GoalRelationRecord => ({
  relation_id: id, project_id: "board", type, from_goal_id: from, to_goal_id: to, state: "active", reason: 'Dependency "reason" <safe>',
  created_by: "user", created_at: "2026-09-05", deactivated_at: null });
const view = (goals: GoalsTreeItem[], relations: GoalRelationRecord[] = []): GoalsTreeView => ({ goals, archived_goals: [], trashed_goals: [], snapshot: { relations } });

test("Goals opens its registered stage from the plugin panel and supplies the shared directory", () => {
  const id = builtinPluginUuid("goals");
  const stage = goalsManifest.ui.views?.find(view => view.slot === "stage");
  assert.ok(stage?.contribution_id);
  assert.equal(createWorkbenchUiHost().list().some(entry => entry.contribution_id === stage.contribution_id), false);
  const registration = PAGE_REGISTRATIONS.find(entry => entry.manifest.plugin_uuid === id);
  assert.ok(registration);
  const host = createWorkbenchUiHost(pluginWorkbenchPacks([registration]));
  assert.equal(host.list().find(entry => entry.contribution_id === stage.contribution_id)?.plugin_id, id);
  assert.ok(releasePage(id).client, "the Goals stage has a page in its package");
  const panel = renderPluginRail({ readText: t.text, escapeHtml, icon }, [id], pagePluginDirectory());
  const entry = panel.match(new RegExp(`<button [^>]*data-plugin-id="${id}"[^>]*>`))?.[0];
  assert.ok(entry);
  assert.ok(entry.includes(`data-work-surface-open="${id}"`));
  assert.match(entry, /title="目标"/);
  assert.doesNotMatch(entry, /is-current|aria-current|data-directory-open/);
  assert.deepEqual(goalsManifest.actions?.filter(entry => isDirectoryListSource(entry.action)).map(entry => entry.capability_id), ["goals.directory.list"]);
});

test("collection selection preserves requested/active precedence without defaulting the current list to the first Goal", () => {
  const first = item("first"), active = item("active"), requested = item("requested");
  const model = { ...view([first, active, requested]), archived_goals: [requested, active], trashed_goals: [first],
    active_goal_id: "active", counts: { waiting_for_human: 1, executing: 2, execution_pending: 0,
      execution_blocked: 2, invalidated: 6 } };
  const before = structuredClone(model);
  const select = (id?: string, archive = false, trash = false) =>
    buildGoalCollectionModel(model, id, archive, trash, t.text);
  assert.equal(select("requested").selected, requested);
  assert.equal(select("missing").selected, active);
  assert.equal(select().selected, active);
  // 91B-2: the archive and trash pages open on their whole list; only an asked-for Goal of theirs is selected, never the current active one.
  assert.equal(select(undefined, true).selected, undefined, "Archive does not use the current active Goal");
  assert.equal(select("active", true).selected, active);
  assert.equal(select("first", false, true).selected, first);
  assert.equal(select("active", false, true).selected, undefined, "Trash does not fall back to its first Goal");
  const noActive = { ...model, active_goal_id: null };
  const noDefault = buildGoalCollectionModel(noActive, undefined, false, false, t.text);
  assert.equal(noDefault.selected, undefined, "Current list does not open the first Goal by default");
  assert.doesNotMatch(
    renderer.renderGoalStageList(noActive, noDefault),
    /aria-pressed="true"/,
  );
  const current = select();
  // SYS-09: cancellation has its own count and cannot inflate the blocked count.
  assert.equal(current.collectionNote, `需要你决定 1 · 进行中 2 · ${t.text("goals.state-execution-blocked.label")} 2 · 已取消 6`);
  withGoalLocale("en", () => assert.ok(select().collectionNote.endsWith(`${t.text("goals.state-execution-blocked.label")} 2 · Canceled 6`)));
  const compact = renderer.renderGoalRefreshDirectory(model, current);
  const stage = renderer.renderGoalStageList(model, current);
  const chrome = renderer.renderTreeChrome(model);
  assert.ok(compact.includes(t.text("goals.tree-ui.count-suffix-goals", { count: 3, suffix: "" })));
  assert.match(chrome, /class="[^"]*tree-filter-trigger"[^>]*data-tree-filter-trigger/);
  assert.match(stage, /data-goal-stage-list/);
  assert.doesNotMatch(stage, /data-directory-panel/);
  assert.match(stage, /data-goal-list-view/);
  assert.match(stage, /data-goal-collection-fold="current"[^>]*\sopen/);
  assert.match(stage, /class="mw-collection-mark"/);
  assert.match(stage, /data-goal-collection-fold="archive"/);
  assert.match(stage, /data-goal-collection-fold="trash"/);
  assert.match(stage, /data-tree-root/);
  assert.match(stage, /data-collection-tree="archive"/);
  assert.match(stage, /data-collection-tree="trash"/);
  assert.doesNotMatch(stage, /data-goal-collection-fold="archive"[^>]*\sopen/);
  assert.match(stage, /data-select-goal="active" aria-pressed="true"/);
  assert.match(compact, /data-refresh-tree-chrome hidden/);
  assert.doesNotMatch(compact, /data-directory-panel|data-goal-list-view/);
  assert.match(compact, /data-tree-scroll/);
  assert.match(compact, /data-goal-collection-fold="current"/);
  const archive = withGoalLocale("en", () => {
    const collection = select(undefined, true);
    return {
      stage: renderer.renderGoalStageList(model, collection),
      refresh: renderer.renderGoalRefreshDirectory(model, collection),
    };
  });
  assert.match(archive.refresh, /Can be restored any time/);
  assert.doesNotMatch(archive.refresh, /data-global-search|tree-search|data-archive-link|data-trash-link|data-directory-panel/);
  assert.match(archive.stage, /data-goal-collection-fold="archive"[^>]*\sopen/);
  assert.match(archive.stage, /data-collection-open/);
  assert.doesNotMatch(archive.stage, /data-directory-panel/);
  assert.match(archive.stage, /data-tree-root/);
  const empty = buildGoalCollectionModel({ ...model, goals: [] }, undefined, false, false, t.text);
  assert.equal(empty.selected, undefined);
  assert.equal(empty.selectedId, "");
  assert.equal(empty.title, "Molis Work");
  assert.ok(renderer.renderGoalRefreshDirectory({ ...model, goals: [] }, empty).includes(t.text("goals.tree-ui.count-suffix-goals", { count: 0, suffix: "" })));
  assert.deepEqual(model, before);
});

test("the stage tree retains nesting, sibling order, selected row, progress, and cyclic leftovers once", () => {
  const parent = item("parent", 'Parent "<title>');
  const ready = item("ready");
  const blocked = { ...item("blocked"), status: "execution_blocked" as const, display_status: "blocked" as const };
  const done = { ...item("done"), display_status: "completed" as const };
  const cycleA = item("cycle-a"), cycleB = item("cycle-b");
  const leaf = item("leaf");
  const relations = [relation("c1", "part_of", "done", "parent"), relation("c2", "part_of", "blocked", "parent"), relation("c3", "part_of", "ready", "parent"),
    relation("c4", "part_of", "leaf", "ready"),
    relation("cycle1", "part_of", "cycle-a", "cycle-b"), relation("cycle2", "part_of", "cycle-b", "cycle-a")];
  const html = renderer.renderGoalTree(view([parent, done, blocked, ready, leaf, cycleA, cycleB], relations), "ready");
  assert.match(html, /Parent &quot;&lt;title&gt;/);
  assert.match(html, /class="tree-children"/);
  assert.match(html, /data-tree-toggle/);
  assert.match(html, /data-tree-depth="0"/);
  assert.match(html, /data-tree-depth="1"/);
  assert.match(html, /data-tree-depth="2"/);
  assert.match(html, /class="tree-leading"/);
  assert.equal((html.match(/class="tree-avatar is-unknown"/g) ?? []).length, 7);
  assert.equal((html.match(/<time class="tree-created"/g) ?? []).length, 7);
  assert.match(html, />9月5日</);
  assert.doesNotMatch(html, /class="tree-ref"/);
  assert.doesNotMatch(html, /tree-progress is-empty/);
  assert.ok(html.indexOf('data-goal-id="ready"') < html.indexOf('data-goal-id="blocked"'));
  assert.ok(html.indexOf('data-goal-id="blocked"') < html.indexOf('data-goal-id="done"'));
  assert.match(html, /data-select-goal="ready" aria-pressed="true"/);
  assert.match(html, /aria-label="1\/3 完成，1 个阻塞"/);
  assert.match(html, /--tree-progress:33%/);
  const leafChunk = html.split('data-goal-id="leaf"')[1]?.split("data-goal-id=")[0] ?? "";
  const doneChunk = html.split('data-goal-id="done"')[1]?.split("data-goal-id=")[0] ?? "";
  const blockedChunk = html.split('data-goal-id="blocked"')[1]?.split("data-goal-id=")[0] ?? "";
  assert.match(leafChunk, /aria-label="0\/1 完成"/);
  assert.match(doneChunk, /aria-label="1\/1 完成"/);
  assert.match(blockedChunk, /tree-progress is-blocked/);
  assert.match(blockedChunk, /aria-label="0\/1 完成，1 个阻塞"/);
  for (const id of ["parent", "ready", "blocked", "done", "leaf", "cycle-a", "cycle-b"]) assert.equal(html.split(`data-goal-id="${id}"`).length - 1, 1);
});

test("tree dependencies preserve outgoing direction, archived results, missing targets, and searchable reasons", () => {
  const current = item("current"), blocked = { ...item("blocked"), status: "execution_blocked" as const };
  const archived = { ...item("archived", "Archived result"), display_status: "completed" as const };
  current.relations = [relation("a", "depends_on", "current", "archived"), relation("b", "depends_on", "current", "blocked"),
    relation("c", "depends_on", "current", "missing"), relation("d", "depends_on", "upstream", "current"),
    { ...relation("e", "depends_on", "current", "inactive"), state: "inactive" }];
  const model = { ...view([current, blocked]), archived_goals: [archived] };
  const html = renderer.renderGoalTree(model, "current", [current]);
  assert.match(html, /tree-relations is-blocked/);
  assert.match(html, /3 个前置/);
  assert.match(html, /1 个阻塞/);
  assert.match(html, /tree-relations-copy/);
  assert.doesNotMatch(html, /tree-relations-mark|tree-meta-line/);
  assert.match(html, /data-select-goal="archived"/);
  assert.match(html, /已完成，不再阻塞/);
  assert.match(html, /data-select-goal="missing"/);
  assert.match(html, /dependency &quot;reason&quot; &lt;safe&gt;/);
  assert.doesNotMatch(html, /data-select-goal="upstream"|data-select-goal="inactive"/);
});

test("tree chrome keeps status counts, localized copy, and empty states", () => {
  const ready = item("ready"), completed = { ...item("done"), display_status: "completed" as const };
  const archived = { ...item("old"), status: "archived" as const };
  const model = { ...view([ready, item("also-ready"), completed]), archived_goals: [archived], trashed_goals: [item("trash")] };
  const html = renderer.renderTreeChrome(model);
  assert.match(html, /value="continue" data-status-filter><span><span>continue<\/span><\/span><small>2<\/small>/);
  assert.match(html, /value="completed" data-status-filter/);
  assert.doesNotMatch(html, /value="blocked" data-status-filter/);
  assert.doesNotMatch(html, /value="archived" data-status-filter|value="trashed" data-status-filter/);
  assert.doesNotMatch(html, /data-global-search|tree-search|data-archive-link|data-trash-link|data-navigator-view/);
  assert.match(html, /class="[^"]*tree-filter-trigger"[^>]*data-tree-filter-trigger/);
  assert.doesNotMatch(html, /data-collapse-all|折叠全部|Collapse all/);
  const english = withGoalLocale("en", () => renderer.renderTreeChrome(model));
  assert.doesNotMatch(english, /value="archived" data-status-filter/);
  assert.doesNotMatch(english, /data-collapse-all|折叠全部|Collapse all/);
  assert.match(renderer.renderTreeChrome(view([])), /当前还没有可筛选的目标/);
  assert.equal(renderer.renderGoalTree(view([]), ""), '<ul class="mw-tree goal-tree" data-tree-root></ul>');
});

test("stage list keeps current, archive and trash collection folds", () => {
  const emptyModel = {
    ...view([]), active_goal_id: null, counts: { waiting_for_human: 0, executing: 0, execution_pending: 0, execution_blocked: 0, invalidated: 0 },
  };
  const emptyCollection = buildGoalCollectionModel(emptyModel, undefined, false, false, t.text);
  const empty = renderer.renderGoalStageList(view([]), emptyCollection);
  assert.doesNotMatch(empty, /data-directory-panel|data-select-goal|data-tree-root/);
  assert.match(empty, /data-goal-collection-fold="current"[^>]*\sopen/);
  assert.match(empty, /还没有目标/);
  assert.match(empty, /data-goal-collection-fold="archive"/);
  assert.match(empty, /data-goal-collection-fold="trash"/);
  assert.match(empty, /还没有已归档的目标/);
  assert.match(empty, /回收站是空的/);
  assert.doesNotMatch(empty, /data-goal-collection-fold="archive"[^>]*\sopen/);
  assert.doesNotMatch(empty, /data-goal-collection-fold="trash"[^>]*\sopen/);
  const archived = { ...item("old"), status: "archived" as const };
  const trashed = item("gone");
  const current = item("live");
  const model = { ...view([current]), archived_goals: [archived], trashed_goals: [trashed],
    active_goal_id: "live", counts: { waiting_for_human: 0, executing: 0, execution_pending: 0, execution_blocked: 0, invalidated: 0 } };
  const html = renderer.renderGoalStageList(model, buildGoalCollectionModel(model, "old", true, false, t.text));
  assert.match(html, /data-tree-root/);
  assert.match(html, /data-select-goal="live"/);
  assert.doesNotMatch(html, /data-goal-collection-fold="current"[^>]*\sopen/);
  assert.match(html, /data-collection-tree="archive"/);
  assert.match(html, /data-select-goal="old" aria-pressed="true"/);
  assert.match(html, /data-goal-collection-fold="archive"[^>]*\sopen/);
  assert.match(html, /data-collection-tree="trash"/);
  assert.match(html, /data-select-goal="gone"/);
  const english = withGoalLocale("en", () => renderer.renderGoalStageList(view([]), buildGoalCollectionModel({
    ...view([]), active_goal_id: null, counts: { waiting_for_human: 0, executing: 0, execution_pending: 0, execution_blocked: 0, invalidated: 0 },
  }, undefined, false, false, t.text)));
  assert.match(english, />Current<\/strong>/);
  assert.match(english, /No goals yet/);
});

test("list rows show created date and creator avatar instead of Goal id", () => {
  assert.equal(goalTreeCreatorInitial("demo-user"), "D");
  assert.equal(typeof goalTreeCreatorHue("demo-user"), "number");
  const html = renderer.renderGoalTree(view([item("V1", "Root", "demo-user")]), "V1");
  assert.match(html, /class="tree-avatar"[^>]*>D</);
  const fromCreatedBy = renderer.renderGoalTree({
    ...view([item("draft")]),
    goals: [{ ...item("draft"), created_by: "demo-user" }],
  }, "draft");
  assert.match(fromCreatedBy, /class="tree-avatar"[^>]*>D</);
  assert.match(html, /<span class="tree-copy"><span class="tree-title-line">/);
  assert.match(html, /class="tree-created-meta"/);
  assert.match(html, /aria-label="创建人 demo-user"/);
  assert.match(html, /<time class="tree-created" datetime="2026-09-05"[^>]*>9月5日<\/time>/);
  assert.doesNotMatch(html, /class="tree-ref"|Goal 编号/);
});

// Merged from tests/goals-navigation-model.test.ts
test("Goal browser projection keeps supplied child order and display state while omitting unrelated facts", () => {
  const parent = { goal: { goal_id: "parent", title: "Parent </script>", decomposition_state: "closed_compound" as const,
    private_input: "do not send to navigation" }, status: "execution_pending" as const, display_status: "waiting" as const,
    status_label: "等候", action_summary: "Children first", main_action_label: "Read children", runs: ["private-run"] };
  const child: GoalsNavigationItem = { goal: { goal_id: "archived", title: 'Child "title"', decomposition_state: "closed_leaf" },
    status: "archived", display_status: "completed", status_label: "归档", action_summary: "Kept history", main_action_label: "Restore" };
  const second: GoalsNavigationItem = { ...child, goal: { ...child.goal, goal_id: "second" }, status: "replaced" as GoalsNavigationItem["status"] };
  const original = structuredClone(parent);
  const result = buildGoalsNavigationItems([parent], id => { assert.equal(id, "parent"); return [second, child]; }, () => "<svg>status owner</svg>");
  assert.deepEqual(result, [{ goal: { goal_id: "parent", title: "Parent </script>" }, status: "waiting", status_label: "等候",
    status_meaning: "Children first", status_icon: "<svg>status owner</svg>", is_waiting_parent: true, is_compound_parent: true,
    children: [
      { goal: { goal_id: "second", title: 'Child "title"' }, status: "completed", status_label: "归档", status_meaning: "Kept history", next_action: "Restore" },
      { goal: { goal_id: "archived", title: 'Child "title"' }, status: "archived", status_label: "归档", status_meaning: "Kept history", next_action: "Restore" },
    ] }]);
  assert.deepEqual(parent, original);
  assert.doesNotMatch(JSON.stringify(result), /private_input|private-run|decomposition_state/);
  const leaf = buildGoalsNavigationItems([{ ...parent, goal: { ...parent.goal, decomposition_state: "abstract" }, display_status: "continue" }], () => [], () => "")[0]!;
  assert.equal(leaf.is_waiting_parent, false);
  assert.equal(leaf.is_compound_parent, false);
  assert.deepEqual(leaf.children, []);
  const eventParent = buildGoalsNavigationItems([{
    goal: { goal_id: "parent-event", title: "Event parent", decomposition_state: "closed_compound" },
    status: "executing", display_status: "in_progress", status_label: "正在推进",
    action_summary: "整合工作", main_action_label: "记录进展", event_work: true,
  }], () => [], () => "")[0]!;
  assert.equal(eventParent.is_compound_parent, false);
});
