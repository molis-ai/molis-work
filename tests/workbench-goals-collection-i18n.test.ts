import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { GOALS_PLUGIN_ID, goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { openTestHome } from "./fixtures/test-home.js";
import { goalParts, readGoalsStage } from "./fixtures/goals-stage.js";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { goalFixture, renderMolisWorkWeb, renderMolisWorkRefreshFragment, type MolisWorkWebView } from "./workbench-renderer-fixture.js";

// RAC-773: use the real LocalHost + desktop Workbench assembly, including its Manifest word registration.
// No test-supplied translator or collection builder can repair the shell's own collection-model call.
const PROJECT = "collection-i18n";
const AT = "2026-10-25T00:00:00.000Z";
const USER_TITLE = "可随时恢复";
const USER_OUTCOME = "可恢复；历史与关联处理记录会保留";

function userGoal(trash: boolean) {
  return {
    goal: { project_id: PROJECT, goal_id: "user-goal", title: USER_TITLE, outcome: USER_OUTCOME, why: "", business_logic: "",
      in_scope: [], out_of_scope: [], constraints: [], required_inputs: [], promised_outputs: [], decomposition_review: null,
      definition_state: "accepted", decomposition_state: "closed_leaf", validity_state: "valid", fulfillment_state: "unmet",
      trashed_at: trash ? AT : null, trashed_by: trash ? "user" : null, archived_at: trash ? null : AT, archived_by: trash ? null : "user",
      priority: 1, accepted_by: "user", accepted_at: AT, created_at: AT, updated_at: AT, acceptance_criteria: [] },
    status: trash ? "trashed" : "archived", display_status: "completed", status_label: "", main_action_label: "", action_summary: "",
    relations: [], input_bindings: [], policy_bindings: [], events: [], resolved_policy: { human_approval: false }, event_work: false,
  };
}

type TestGoalView = ReturnType<typeof userGoal>;
type GoalsCollectionWebView = MolisWorkWebView & {
  snapshot: {
    board: { project_id: string; title: string; active_goal_id: string | null; created_at: string; updated_at: string };
    cursor: number;
    goals: TestGoalView["goal"][];
    relations: unknown[];
    goal_tree_proposals: unknown[];
  };
  active_goal_id: string | null;
  goals: TestGoalView[];
  archived_goals: TestGoalView[];
  trashed_goals: TestGoalView[];
  counts: Record<string, number>;
  input_bindings: unknown[];
  policy_bindings: unknown[];
  events: unknown[];
  feed: { sources: unknown[]; feed_items: unknown[]; attention_entries: unknown[]; runs: unknown[]; out_rules: unknown[] };
};

function view(): GoalsCollectionWebView {
  return {
    snapshot: { board: { project_id: PROJECT, title: "Collection test", active_goal_id: null, created_at: AT, updated_at: AT },
      cursor: 0, goals: [], relations: [], goal_tree_proposals: [] },
    project: { project_id: PROJECT, display_name: "Collection test" }, projects: [{ project_id: PROJECT, display_name: "Collection test" }],
    route_prefix: `/projects/${PROJECT}`, demo: false, active_goal_id: null,
    goals: [], archived_goals: [], trashed_goals: [], enabled_plugins: [builtinPluginUuid("goals")],
    counts: { waiting_for_human: 0, executing: 0, execution_blocked: 0, execution_pending: 0, satisfied: 0, invalidated: 0, trashed: 0, archived: 0 },
    input_bindings: [], policy_bindings: [], events: [],
    feed: { sources: [], feed_items: [], attention_entries: [], runs: [], out_rules: [] },
  };
}

const collections = [
  { name: "archive", trash: false, label: "Archived", pageTitle: "Archived goals · Molis Work", emptyTitle: "No archived goals yet",
    note: "Can be restored any time", detail: "Goals can be archived from the top of their page while keeping full history.",
    zhLabel: "已归档", zhTitle: "已归档目标 · Molis Work", zhNote: "可随时恢复" },
  { name: "trash", trash: true, label: "Trash", pageTitle: "Trash · Molis Work", emptyTitle: "Trash is empty",
    note: "Can be restored anytime. History and relationship records are preserved.", detail: "Goals in Trash stay out of your active list and can be restored here anytime.",
    zhLabel: "回收站", zhTitle: "回收站 · Molis Work", zhNote: "可随时恢复，历史记录和关联变更记录都会保留。" },
] as const;
const entries = [{ name: "page", render: renderMolisWorkWeb }, { name: "refresh", render: renderMolisWorkRefreshFragment }] as const;

for (const entry of entries) for (const collection of collections) {
  test(`RAC-773: production ${entry.name} renders the ${collection.name} collection in English`, () => {
    const html = runWithLocale("en", () => entry.render(view(), undefined, !collection.trash, collection.trash));
    const surface = entry.name === "page" ? runWithLocale("en", () => goalFixture(view(), undefined, !collection.trash, collection.trash)) : html;
    assert.ok(surface.includes(`<h1>${collection.emptyTitle}</h1>`), "the visible empty collection heading is English");
    assert.ok(!surface.includes("data-goal-view="), "an empty list has no selected Goal");
    if (entry.name === "page") {
      assert.ok(html.includes(`<title>${collection.pageTitle}</title>`), "the production document title comes from the collection model");
      assert.equal(/id="goal-document-pane"[^>]*aria-label="([^"]*)"/.exec(surface)?.[1], collection.label, "collectionTitle labels the real document pane");
      const emptyCollection = /<div class="archive-empty">([\s\S]*?)<\/div>/.exec(surface)?.[1];
      assert.equal(/<p>([^<]*)<\/p>/.exec(emptyCollection ?? "")?.[1], collection.detail, "the actual empty-collection paragraph is English");
    } else {
      assert.ok(surface.includes(`<small>${collection.note}</small>`), "the actual refresh footer consumes the collection model's English note");
      assert.ok(!surface.includes(`<small>${collection.zhNote}</small>`));
    }
  });
}

test("RAC-773: production collection chrome retains the Chinese locale", () => {
  for (const entry of entries) for (const collection of collections) {
    const html = runWithLocale("zh", () => entry.render(view(), undefined, !collection.trash, collection.trash));
    const surface = entry.name === "page" ? runWithLocale("zh", () => goalFixture(view(), undefined, !collection.trash, collection.trash)) : html;
    if (entry.name === "page") {
      assert.ok(html.includes(`<title>${collection.zhTitle}</title>`));
      assert.equal(/id="goal-document-pane"[^>]*aria-label="([^"]*)"/.exec(surface)?.[1], collection.zhLabel);
    } else assert.ok(surface.includes(`<small>${collection.zhNote}</small>`));
  }
});

test("RAC-773: production collection rendering never translates a person's Goal title or outcome", () => {
  for (const entry of entries) for (const collection of collections) {
    const model = view(), goal = userGoal(collection.trash);
    model.snapshot.goals = [goal.goal];
    if (collection.trash) model.trashed_goals = [goal]; else model.archived_goals = [goal];
    const html = runWithLocale("en", () => entry.render(model, "user-goal", !collection.trash, collection.trash));
    const surface = entry.name === "page" ? runWithLocale("en", () => goalFixture(model, "user-goal", !collection.trash, collection.trash)) : html;
    assert.equal(new RegExp(`<h1 id="${collection.trash ? "trash-" : ""}goal-title-user-goal">([^<]*)</h1>`).exec(surface)?.[1], USER_TITLE);
    assert.ok(surface.includes(`>${USER_OUTCOME}<`), "the person's outcome is rendered verbatim, even though it is also a translation key");
    if (entry.name === "page") assert.ok(html.includes(`<title>${USER_TITLE} · Molis Work</title>`));
  }
});

test("GREV-02: a list-only refresh adds and removes the empty message inside the affected collection", async t => {
  const served = await openTestHome(t);
  const project = await served.createProject("Lists", [GOALS_PLUGIN_ID]);
  const { project_id } = project;
  const client = bindActionClient(served.host.actionClient(project.reference), () => ({
    actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" },
    project_id, permissions: ["goals:read", "goals:write"],
  }));
  const goal_id = "user-goal";
  await client.invoke(goalsActions.create, { goal_id, title: USER_TITLE, idempotency_key: "create" });
  for (const { name, emptyTitle } of collections) {
    const move = (inside: boolean) => {
      const action = { goal_id, idempotency_key: `${name}-${inside}` };
      return name === "archive"
        ? client.invoke(goalsActions.archive, { ...action, archived: inside })
        : client.invoke(goalsActions.trash, { ...action, trashed: inside });
    };
    const refresh = async (locale: string) => {
      const page = await readGoalsStage(`${served.origin}/projects/${project_id}`,
        { route_kind: "refresh", view: name, projection: "collection" }, locale);
      const html = goalParts(page, project_id, project.display_name, locale).refresh();
      assert.equal(page.data?.selected, null);
      assert.equal(html.includes("data-document-pane"), false, "list updates leave the document and its drafts in place");
      const start = html.indexOf(`data-goal-collection-fold="${name}"`);
      assert.ok(start > html.indexOf("data-tree-scroll") && html.includes("data-tree-scroll"));
      const end = html.indexOf("</details>", start);
      assert.ok(end > start);
      return html.slice(start, end);
    };
    const empty = async (locale: string, title: string) => {
      const list = await refresh(locale);
      assert.ok(list.includes(`<h1>${title}</h1>`));
      assert.ok(list.includes(`href="/projects/${project_id}/"`), "the return link keeps the project");
      assert.equal(list.includes(`data-select-goal="${goal_id}"`), false);
    };
    await empty("en", emptyTitle);
    await move(true);
    const populated = await refresh("en");
    assert.ok(populated.includes(`data-select-goal="${goal_id}"`));
    assert.ok(populated.includes(USER_TITLE));
    assert.equal(populated.includes(emptyTitle), false);
    await move(false);
    await empty("zh", name === "archive" ? "还没有已归档的目标" : "回收站是空的");
    await empty("ja", name === "archive" ? "アーカイブ済みの目標はまだありません" : "ゴミ箱は空です");
  }
});
