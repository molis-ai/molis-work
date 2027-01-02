import assert from "node:assert/strict";
import { goalsRenderers, testGoalUi as test, withGoalLocale } from "./goals-page-mount.js";
import {
  createGoalStateExplainer,
  mapJournalHistoryItems,
  mergeGoalHistoryItems,
  type GoalsContextItem,
  type GoalsContextView,
  type GoalsDocumentContext,
  type GoalsDocumentItem,
  type GoalsPolicyItem,
  type GoalsRelationItem,
} from "@molis-ai/molis-work-plugin-goals";
import {
  renderHistoryItemBody,
  renderWorkEventBody,
  type GoalsDialogItem,
  type GoalsFactorsPrimitives,
} from "@molis-ai/molis-work-plugin-goals/page";
import type { GoalEventTimelineItem, GoalRelationRecord, GoalWorkEventRecord } from "@molis-ai/molis-work-plugin-goals/contract";
import { currentLocale } from "@molis-ai/molis-work-app-local-host/testing";
import { icon, renderStateRing, t } from "@molis-ai/molis-work-plugin-sdk/ui";

const escapeHtml = (value: unknown) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const renderer = goalsRenderers.document({ eventReviewVersion: id => `review-${id}`, translate: t.text, escapeHtml, icon,
  formatDate: value => value ?? "", renderStatus: status => status, renderVisibleGoalStatus: item => item.display_status });
const context: GoalsDocumentContext = { activeGoalId: null, decisionCount: 0,
  relatedWorkHtml: "", artifactHtml: "", coverageHtml: "" };
const item = (): GoalsDocumentItem => ({
  goal: { goal_id: "goal-a", title: '保留用户标题 "<title>', priority: 7, created_at: "2026-09-05", updated_at: "2026-09-05",
    fulfillment_state: "unmet", definition_state: "accepted", outcome: 'Result "<safe>', why: "Why", business_logic: "Behavior",
    in_scope: ["Scope"], out_of_scope: [], constraints: [], required_inputs: [], promised_outputs: [],
    accepted_by: "user-confirmed-via:codex", archived_at: null, trashed_at: null, trashed_by: null,
    acceptance_criteria: Array.from({ length: 6 }, (_, index) => ({ goal_id: "goal-a", criterion_id: "c" + index, statement: "Requirement " + index,
      pass_condition: "Result " + index, decision_method: "inspection", target: null, required_evidence: [] })) },
  status: "execution_pending", display_status: "continue", relations: [],
  main_action_label: 'Continue "<safe>', action_summary: "Next action",
  events: [],
});
const render = (value: GoalsDocumentItem, overrides: Partial<GoalsDocumentContext> = {}) => renderer.renderGoalDocument(value, { ...context, ...overrides }, true);

test("collection placeholders preserve full versus refresh behavior", () => {
  const compact = renderer.renderEmptyGoalCollection(true, false);
  assert.match(compact, /回收站是空的/);
  assert.doesNotMatch(compact, /<p>|<a /);
  const trash = renderer.renderEmptyGoalCollection(true, true);
  assert.match(trash, /移入回收站的目标不会出现在当前目标列表中，需要时可随时在这里恢复/);
  assert.match(trash, /href="\/"/);
  const archive = withGoalLocale("en", () => renderer.renderEmptyGoalCollection(false, true));
  assert.match(archive, /No archived goals yet/);
  assert.match(archive, /while keeping full history/);
  assert.doesNotMatch(archive, /Trash is empty/);
});

test("document keeps Goal facts in the timeline layout and escapes titles", () => {
  const value = item(), html = render(value);
  assert.match(html, /保留用户标题 &quot;&lt;title&gt;/);
  assert.match(html, /Result &quot;&lt;safe&gt;/);
  assert.match(html, /data-goal-event-document/);
  assert.match(html, /data-event-timeline/);
  assert.match(html, /data-current-summary/);
  assert.doesNotMatch(html, /data-goal-tab="overview"/);
  assert.doesNotMatch(html, /data-open-quick-record/);
  assert.doesNotMatch(html, /data-set-active-goal/);
  assert.doesNotMatch(render(value, { activeGoalId: "goal-a" }), /data-set-active-goal/);
  assert.match(renderer.renderGoalDocument(value, context, false), /data-goal-view="goal-a"[^>]* hidden/);
});

test("document next action no longer follows Claim/Run projection for the new reading surface", () => {
  const html = render(item());
  assert.match(html, /data-goal-event-document/);
  assert.doesNotMatch(html, /data-open-goal-tui/);
  assert.doesNotMatch(html, /class="goal-primary-action"/);
});

test("archived and trashed documents keep restore/history behavior and localized empty copy", () => {
  const value = item();
  const archived = render({ ...value, goal: { ...value.goal, archived_at: "2026-09-05" }, display_status: "completed" });
  assert.match(archived, /data-goal-archive="false"/);
  assert.doesNotMatch(archived, /data-open-quick-record|data-set-active-goal|data-goal-archive="true"|class="goal-mode-switch"/);
  const trashed = renderer.renderTrashGoalDocument({ ...value, goal: { ...value.goal, trashed_at: "2026-09-05" },
    events: [{ type: "goal.trashed", actor_id: 'Actor "<x>', reason: 'Reason "<y>' }] }, true);
  assert.match(trashed, /data-open-goal-restore/);
  assert.match(trashed, /Actor &quot;&lt;x&gt;/);
  assert.match(trashed, /Reason &quot;&lt;y&gt;/);
  assert.doesNotMatch(trashed, /data-open-quick-record|data-open-goal-tui|data-set-active-goal/);
  const empty = { ...value, goal: { ...value.goal, acceptance_criteria: [] } };
  const english = withGoalLocale("en", () => render(empty));
  assert.match(english, /保留用户标题 &quot;&lt;title&gt;/);
  assert.match(english, /data-goal-event-document/);
});

test("accepted Goal description keeps original constraints, inputs and outputs without a draft editor", () => {
  const value = item();
  value.goal = {
    ...value.goal,
    constraints: ["原约束：只修改已确认的文案"],
    required_inputs: ["原输入：用户已确认的发布说明"],
    promised_outputs: ["原输出：可读的最终说明文档"],
  };
  const html = render(value);
  const description = html.slice(html.indexOf('data-event-panel="description"'), html.indexOf('data-event-panel="requirements"'));
  assert.match(description, /原约束：只修改已确认的文案/);
  assert.match(description, /原输入：用户已确认的发布说明/);
  assert.match(description, /原输出：可读的最终说明文档/);
  assert.doesNotMatch(html, /data-draft-form|data-open-goal-edit/);
});

test("accepted Goal requirements keep original criterion details expandable without becoming current completion", () => {
  const value = item();
  value.goal.acceptance_criteria = [
    { goal_id: "goal-a", criterion_id: "legacy-read-criterion", statement: "能够查看原字段", decision_method: "inspection",
      pass_condition: "原约束、输入和输出逐项显示", target: { value: 90, unit: "分" }, required_evidence: ["inspection", "original-report"] },
    { goal_id: "goal-a", criterion_id: "c-object", statement: "Object target", decision_method: "measurement", pass_condition: "Verified",
      target: { min: 1, max: 3 }, required_evidence: [] },
  ];
  const html = render(value, { artifactHtml: "<h3>关联结果</h3><article>Artifact owner</article>" });
  const requirements = html.slice(html.indexOf('data-event-panel="requirements"'));
  const detailsStart = requirements.indexOf("<details");
  const detailsEnd = requirements.indexOf("</details>");
  assert.ok(detailsStart >= 0 && detailsEnd > detailsStart);
  const details = requirements.slice(detailsStart, detailsEnd + "</details>".length);
  assert.match(details, /<details class="original-goal-criteria"><summary>初始完成标准<\/summary>/);
  assert.match(details, /legacy-read-criterion/);
  assert.match(details, /inspection/);
  assert.match(details, /90 分/);
  assert.match(details, /original-report/);
  assert.match(details, /\{&quot;min&quot;:1,&quot;max&quot;:3\}/);
  assert.doesNotMatch(details, /当前满足|尚未满足|data-locate-event/);
  assert.match(requirements, /还没有完成要求。/);
  assert.match(requirements, /<h3>关联结果<\/h3><article>Artifact owner<\/article>/);
  assert.ok(detailsEnd < requirements.indexOf("Artifact owner"));
  const empty = render({ ...value, goal: { ...value.goal, acceptance_criteria: [] } });
  assert.doesNotMatch(empty, /original-goal-criteria|初始完成标准/);
});

test("event-owned documents keep the note entry and do not restore a draft editor", () => {
  const owned = render({ ...item(), event_work: true });
  assert.match(owned, /data-event-form-open="note"/);
  assert.match(owned, /data-event-form="note"/);
  assert.doesNotMatch(owned, /data-open-goal-edit/);
  assert.doesNotMatch(owned, /data-draft-editor/);
});

test("unowned historical documents hide write triggers and keep reading", () => {
  const html = render(item());
  assert.doesNotMatch(html, /data-open-goal-edit|data-draft-editor|data-event-form-open="note"|data-event-form="note"|data-event-form="type"|data-event-form="agreement"|data-event-form="closure"|data-event-form="continue"/);
  assert.match(html, /data-event-reader="planning"/);
  assert.match(html, /data-event-reader="description"/);
  assert.match(html, /data-event-reader="requirements"/);
  assert.match(html, /data-open-goal-trash/);
});

test("F-goals-08: history timeline and bodies localize all types, effects, concerns, relations and entities across zh/en/ja", () => {
  const operations = [
    "progress_summary", "observation_note", "concern_opened", "concern_resolved",
    "concern_accepted", "concern_overturned", "decision_requested", "user_decision",
    "decision_cited", "agreement_set", "closure_submitted", "completion_reopened",
    "work_resumed", "event_owner_continued", "input_acknowledged",
  ] as const;
  const workItems: GoalEventTimelineItem[] = [
    ...operations.map((op, index) => ({
      event_id: `ev-${op}`,
      kind: "system" as const,
      title: `Title ${op}`,
      heading: null,
      actor_id: "actor-1",
      actor_kind: "runtime" as const,
      received_at: `2026-11-26T00:${String(index).padStart(2, "0")}:00.000Z`,
      journal_seq: index + 1,
      system_operation: op,
      type_id: null,
      type_name: null,
      semantic_family: null,
      lane: "other" as const,
    })),
    {
      event_id: "ev-report", kind: "report", title: "Title report", heading: null, actor_id: "actor-1", actor_kind: "runtime",
      received_at: "2026-11-26T00:20:00.000Z", journal_seq: 20, system_operation: null,
      type_id: "t1", type_name: null, semantic_family: "delivery", lane: "result",
    },
    {
      event_id: "ev-config", kind: "configuration", title: "Title config", heading: null, actor_id: "actor-1", actor_kind: "runtime",
      received_at: "2026-11-26T00:21:00.000Z", journal_seq: 21, system_operation: null,
      type_id: null, type_name: null, semantic_family: null, lane: "other",
    },
    {
      event_id: "ev-system-other", kind: "system", title: "Title sys", heading: null, actor_id: "actor-1", actor_kind: "runtime",
      received_at: "2026-11-26T00:22:00.000Z", journal_seq: 22, system_operation: "unknown_op",
      type_id: null, type_name: null, semantic_family: null, lane: "other",
    },
  ];
  const journalEvents = [
    { event_id: "j-1", seq: 1, type: "goal.created", object_type: "goal", object_id: "goal-a", actor_id: "actor-1", at: "2026-11-26T00:23:00.000Z", reason: "", payload: {} },
    { event_id: "j-2", seq: 2, type: "goal.updated", object_type: "goal", object_id: "goal-a", actor_id: "actor-1", at: "2026-11-26T00:24:00.000Z", reason: "", payload: {} },
    { event_id: "j-3", seq: 3, type: "goal.accepted", object_type: "goal", object_id: "goal-a", actor_id: "actor-1", at: "2026-11-26T00:25:00.000Z", reason: "", payload: {} },
    { event_id: "j-4", seq: 4, type: "relation.added", object_type: "relation", object_id: "rel-1", actor_id: "actor-1", at: "2026-11-26T00:26:00.000Z", reason: "Dependency", payload: { from_goal_id: "goal-a", to_goal_id: "goal-b", type: "depends_on" } },
    { event_id: "j-5", seq: 5, type: "relation.deactivated", object_type: "relation", object_id: "rel-1", actor_id: "actor-1", at: "2026-11-26T00:27:00.000Z", reason: "Removed", payload: { from_goal_id: "goal-a", to_goal_id: "goal-b", type: "depends_on" } },
    { event_id: "j-6", seq: 6, type: "goal.custom_event", object_type: "goal", object_id: "goal-a", actor_id: "actor-1", at: "2026-11-26T00:28:00.000Z", reason: "", payload: {} },
  ];
  const journalItems = mapJournalHistoryItems(journalEvents, new Set(), {
    goals: [{ goal_id: "goal-a", title: "Goal A" }, { goal_id: "goal-b", title: "Goal B" }] as never,
    relations: [{ relation_id: "rel-1", from_goal_id: "goal-a", to_goal_id: "goal-b", type: "depends_on" }] as never,
  });
  const merged = mergeGoalHistoryItems({ work: { items: workItems, observed_event_cursor: 30 }, journal: journalItems });
  assert.equal(merged.length, 24);
  const enDocItem = item();
  enDocItem.goal = { ...enDocItem.goal, title: "Goal A", outcome: "Outcome A" };
  const enHtml = withGoalLocale("en", () => render(enDocItem, {
    eventDocument: {
      state: {
        goal_id: "goal-a", owner: { kind: "event_work", source: "web", adopted_at: "2026-11-26T00:00:00.000Z", adopted_by: "actor-1" },
        work_status: "open", can_record: true, completion_effect: false, observed_event_cursor: 30, goal_event_cursor: 30,
        intent: { title: "Goal A", source_kind: "web" }, config: { version: 1 },
        agreement: { version: 1, outcome: "Outcome A", has_minimum_result_agreement: true },
        requirements: [], concerns: [],
        pending_decisions: [{
          request_id: "req-1", event_id: "ev-decision_requested", question: "Proceed?", purpose: "action",
          options: [], scope: { requirement_ids: [], event_ids: [], concern_ids: [], action: "publish" },
          proposed_change: null, commitment: null, status: "pending", created_at: "2026-11-26T00:06:00.000Z",
        }],
        applied_decisions: [], current_decisions: [], latest_reports: [], gaps: [], progress_summary: null, closure: null,
      },
      timeline: { items: merged, next_cursor: null, observed_event_cursor: 30 },
      types: [], description: { outcome: "Outcome A", why: "Why", business_logic: "Logic", in_scope: [], out_of_scope: [], constraints: [], required_inputs: [], promised_outputs: [] },
      transfer: { kind: "none" }, acceptance: null,
    } as never,
  }));
  const navStart = enHtml.indexOf("<nav data-event-timeline");
  const navEnd = enHtml.indexOf("</nav>", navStart);
  const enTimeline = enHtml.slice(navStart, navEnd);
  assert.doesNotMatch(enTimeline, /\p{Script=Han}/u, `English timeline must not leak Chinese labels: ${enTimeline}`);
  assert.match(enTimeline, /Needs your decision/, "decision_requested must match via type_key in English");

  // user_decision body: authorize_agreement_change, concern_ids label, and single HTML escaping of '&'.
  const decisionEvent: GoalWorkEventRecord = {
    event_id: "ev-dec", project_id: "p1", goal_id: "goal-a", kind: "system", type: null,
    title: "Decision", heading: null, actor_id: "web-user", actor_kind: "user", received_at: "2026-11-26T00:10:00.000Z", journal_seq: 10, config_version: 1,
    payload: {
      operation: "user_decision",
      decision_id: "d-1", governance_decision_id: "gd-1", request_id: null, selected_option_id: null,
      conclusion: "Approved", accepts_requirements: false,
      effects: [{ kind: "authorize_agreement_change" }, { kind: "authorize_action", action: "build & deploy" }],
      scope: { requirement_ids: [], event_ids: [], concern_ids: ["c-1"], action: null },
      authorized_change: null,
      config_version: 1,
      agreement_version: 1,
    },
  };
  for (const [locale, expectedEffect, expectedConcern] of [
    ["zh", "批准约定变更", "问题"],
    ["en", "Approve agreement change", "Issue"],
    ["ja", "合意変更を承認", "問題"],
  ] as const) {
    const body = withGoalLocale(locale, () => renderWorkEventBody(decisionEvent, t.text, escapeHtml));
    assert.ok(body.includes(expectedEffect), `${locale} must localize authorize_agreement_change: ${body}`);
    assert.ok(body.includes(expectedConcern), `${locale} must localize concern scope label: ${body}`);
    assert.ok(!body.includes("authorize_agreement_change"), `${locale} must not leak raw enum name`);
    assert.ok(!body.includes("&amp;amp;"), `${locale} must not double-escape ampersand`);
    assert.ok(body.includes("build &amp; deploy"), `${locale} must escape ampersand once`);
    if (locale !== "en") assert.ok(!body.includes("Concern"), `${locale} must not hardcode English Concern`);
    if (locale === "en") assert.doesNotMatch(body, /\p{Script=Han}/u, `en decision body must not leak Chinese: ${body}`);
  }

  // Journal body rendering in English must localize type and relation without leaking Chinese.
  const journalCreatedBody = withGoalLocale("en", () => renderHistoryItemBody(
    journalItems[0]!,
    { journal: journalEvents[0] as never },
    { translate: t.text, escapeHtml },
  ));
  assert.doesNotMatch(journalCreatedBody, /\p{Script=Han}/u, `en journal body must not leak Chinese: ${journalCreatedBody}`);
  const journalRelationBody = withGoalLocale("en", () => renderHistoryItemBody(
    journalItems[3]!,
    { journal: journalEvents[3] as never },
    { translate: t.text, escapeHtml },
  ));
  assert.doesNotMatch(journalRelationBody, /\p{Script=Han}/u, `en relation journal body must not leak Chinese: ${journalRelationBody}`);
});

// Context coverage & child progress (merged from tests/goals-context-ui.test.ts; dead renderAcceptanceSummary dropped with S15-DEAD-13)
test("context distinguishes local satisfaction, historical parent coverage and child direction", () => {
  const { explainWorkState, explainParentCompletion } = createGoalStateExplainer(t.text);
  const contextRenderer = goalsRenderers.context({
    translate: t.text, escapeHtml, icon, currentLocale, explainWorkState, explainParentCompletion,
    subsectionHeading: (_icon, title, description = "") => "<header>" + escapeHtml(t.text(title)) + escapeHtml(t.text(description)) + "</header>",
  });
  const ctxItem = (id: string): GoalsContextItem => ({
    goal: { goal_id: id, title: '用户 "<title>', priority: 1, created_at: "2026-09-05", fulfillment_state: "unmet",
      definition_state: "draft", decomposition_state: "abstract", decomposition_review: null,
      outcome: "", why: "", business_logic: "", in_scope: [], out_of_scope: [], constraints: [], required_inputs: [], promised_outputs: [],
      acceptance_criteria: [] },
    status: "execution_pending", display_status: "continue", relations: [], input_bindings: [],
  });
  const ctxRel = (id: string, type: GoalRelationRecord["type"], from: string, to: string): GoalRelationRecord => ({
    relation_id: id, project_id: "board", type, from_goal_id: from, to_goal_id: to, state: "active", reason: 'Reason "<x>',
    created_by: "user", created_at: "2026-09-05", deactivated_at: null,
  });
  const parent = ctxItem("parent"), child = ctxItem("child");
  parent.goal.definition_state = "accepted"; parent.goal.decomposition_state = "closed_compound";
  child.goal.fulfillment_state = "satisfied"; child.display_status = "completed"; child.status = "satisfied";
  parent.goal.decomposition_review = { status: "complete", coverage: [], open_goal_ids: [], next_step: "",
    contract_coverage: { promised_outputs: [{ parent_promised_output: "Full product", status: "partial", child_outputs: [{ goal_id: "child", promised_output: "One slice" }], reason: "Integration remains" }], acceptance_criteria: [] } };
  const relations = [ctxRel("part", "part_of", "child", "parent"), ctxRel("dep", "depends_on", "parent", "missing")];
  parent.relations = relations; child.relations = relations;
  const model: GoalsContextView = { goals: [parent, child], archived_goals: [], trashed_goals: [], snapshot: { relations } };
  const coverage = contextRenderer.renderContractCoverage(parent, model);
  assert.match(coverage, /部分覆盖/);
  assert.match(coverage, /历史父子层级覆盖信息/);
  const progress = contextRenderer.renderChildProgress(parent, model);
  assert.ok(progress.includes(t.text("goals.goal-state-explanation.done-total-child-goals-complete-each-goal-closes", { done: 1, total: 1 })));
  assert.match(progress, /href="\/goals\/child"/);
  const childHtml = contextRenderer.renderContractCoverage(child, model);
  assert.ok(childHtml.includes(t.text("goals.context-coverage-ui.only-means-current-goal-s-own-agreement-satisfied")));
  assert.match(childHtml, /Full product · 还有缺口/);
  parent.goal.decomposition_review = null;
  assert.match(contextRenderer.renderContractCoverage(parent, model), /早期记录未保存层级覆盖信息/);
});

// Create & trash dialogs (merged from tests/goals-dialogs-ui.test.ts)
const dialogRenderer = goalsRenderers.dialogs({ translate: t.text, escapeHtml, icon });
const dialogGoal = (id: string, display_status: GoalsDialogItem["display_status"], priority: number): GoalsDialogItem => ({
  goal: { goal_id: id, title: 'Title "<safe> ' + id, created_at: "2026-09-05", priority }, status: "execution_pending", display_status,
});

test("create dialog preserves editable Draft fields, limits and parent/dependency ordering without altering input", () => {
  const items = [dialogGoal("finished", "completed", 100), dialogGoal("later", "continue", 10), dialogGoal('first"', "continue", 90)];
  const before = structuredClone(items), html = dialogRenderer.renderCreateDialog(items);
  assert.deepEqual(items, before);
  for (const name of ["goal_id", "priority", "title", "outcome", "why", "business_logic", "acceptance_criteria", "parent_goal_id", "dependency_goal_ids"]) assert.ok(html.includes('name="' + name + '"'));
  assert.match(html, /name="title" required autocomplete="off"/);
  assert.doesNotMatch(html, /name="title"[^>]*maxlength/);
  assert.match(html, /name="priority" type="number" min="0" max="100" value="50"/);
  assert.match(html, /Title &quot;&lt;safe&gt;/);
  const optionIds = [...html.matchAll(/<option value="([^"]*)"/g)].map(match => match[1]);
  assert.deepEqual(optionIds, ["", "first&quot;", "later", "finished"]);
  const dependencyIds = [...html.matchAll(/name="dependency_goal_ids" value="([^"]*)"/g)].map(match => match[1]);
  assert.deepEqual(dependencyIds, ["first&quot;", "later", "finished"]);
  assert.match(html, /data-create-error role="alert" hidden/);
  assert.match(html, /创建目标/);
  assert.doesNotMatch(html, /name="user_confirmed"/);
});

test("empty create and recoverable trash dialogs retain independent creation; BP goals trash reason optional", () => {
  const empty = dialogRenderer.renderCreateDialog([]);
  assert.match(empty, /作为独立目标（不设上级）/);
  assert.doesNotMatch(empty, /name="dependency_goal_ids"/);
  assert.match(empty, /data-parent-preview/);
  assert.match(empty, /data-dependency-preview/);
  const trash = dialogRenderer.renderGoalTrashDialog();
  assert.doesNotMatch(trash, /name="reason"[^>]*maxlength/);
  assert.doesNotMatch(trash, /name="reason"[^>]*required/);
  assert.match(trash, /还有未结束的事项，系统会提示需先处理哪些项目/);
  assert.match(trash, /历史记录会完整保留，关联关系会暂停/);
  assert.match(trash, /data-goal-trash-error role="alert" hidden/);
  for (const hook of ["data-goal-trash-form", "data-goal-trash-title", "data-goal-trash-description", "data-goal-trash-target-title", "data-goal-trash-target-id", "data-goal-trash-note", "data-goal-trash-reason-label", "data-goal-trash-submit", "data-close-goal-trash"]) assert.ok(trash.includes(hook));
  const english = withGoalLocale("en", () => dialogRenderer.renderCreateDialog([]));
  assert.doesNotMatch(english, /创建目标|作为独立目标/);
});

// Policy panel rendering (merged from tests/goals-policy-ui.test.ts; dead renderProgressCheckSummary dropped with S15-DEAD-14)
const policyBase = { human_approval: true };
const policyRenderer = goalsRenderers.policy({ icon, escapeHtml });
const policyItem = {
  goal: { goal_id: 'goal-"<unsafe>' },
  policy_bindings: [{ policy_binding_id: "policy-project", goal_id: null, scope: "project_default", policy: policyBase,
    state: "active", created_by: "user", reason: "Minimum baseline", created_at: "2026-09-05" }],
  resolved_policy: policyBase,
} as GoalsPolicyItem;

test("W1-18-GOAL-POLICY-01 Goals shows current rules and Goal requirements without a Goal override form", () => {
  const html = policyRenderer.renderPolicyEditor(policyItem);
  assert.match(html, /data-goal-policy-requirements/);
  assert.match(html, /data-event-reader="requirements"/);
  assert.doesNotMatch(html, /data-policy-form|name="goal_id"|GOAL OVERRIDE|<input|<textarea/);
  assert.match(html, /<dt>你的确认<\/dt><dd><strong>需要<\/strong>/);
  assert.doesNotMatch(html, /data-live-form="policy-project_default-/);
});

test("archived/read-only policy presentation has no writable forms and locale remains request-local", () => {
  const readOnly = withGoalLocale("en", () => policyRenderer.renderPolicyEditor(policyItem, { editGoal: false }));
  assert.match(readOnly, /Effective rules now/);
  assert.ok(readOnly.includes(withGoalLocale("en", () => t.text("goals.policy-ui.have-final-confirmation"))));
  assert.doesNotMatch(readOnly, /data-policy-form|<input|<textarea/);
  const chinese = withGoalLocale("zh", () => policyRenderer.renderPolicyEditor(policyItem));
  assert.ok(chinese.includes(t.text("goals.policy-ui.effective-rules-now")));
  assert.doesNotMatch(chinese, /Effective rules now/);
});

test("APR-19 Goals renders the resolved approval rule and the link to its platform owner", () => {
  const view = { ...policyItem, resolved_policy: { human_approval: false } };
  const before = structuredClone(view);
  const html = policyRenderer.renderPolicyEditor(view);
  assert.match(html, /href="__PROJECT_RULES_SETTINGS__"/);
  assert.doesNotMatch(html, /<form|name="reason"|name="goal_id"|name="human_approval"|Minimum baseline/);
  assert.deepEqual(view, before);
  const english = withGoalLocale("en", () => policyRenderer.renderPolicyEditor(view));
  assert.match(english, /Effective rules now/);
  assert.match(english, /No final user approval required/i);
});

// Relation panel rendering (merged from tests/goals-relation-ui.test.ts)
const relationRenderer = goalsRenderers.relation({ translate: t.text, escapeHtml, icon });
const relationItem = (id: string, title = id): GoalsRelationItem => ({
  goal: { goal_id: id, title, archived_at: null, priority: 1, created_at: "2026-09-05" },
  status: "execution_pending", display_status: "continue", relations: [], events: [],
});
const relRecord = (id: string, type: GoalRelationRecord["type"], from: string, to: string): GoalRelationRecord => ({
  relation_id: id, project_id: "board", type, from_goal_id: from, to_goal_id: to, state: "active", reason: 'Keep "direction" <safe>',
  created_by: "user", created_at: "2026-09-05", deactivated_at: null,
});

test("relation preserves all nine types, direction, target ordering, and separate Decision history", () => {
  const current = relationItem("current", 'Current "<goal>');
  const target = relationItem("target", "Target");
  const later = { ...relationItem("later"), display_status: "completed" as const };
  current.relations = [relRecord("up", "depends_on", "current", "target"), relRecord("down", "part_of", "target", "current")];
  const view = { goals: [current, later, target], archived_goals: [] };
  const html = relationRenderer.renderRelations(current, view, true, '<aside data-decision-history="owner">Decision history</aside>');
  assert.match(html, /data-current-goal-name="Current &quot;&lt;goal&gt;"/);
  assert.ok(html.includes(`<a href="/" data-work-surface-link="inbox_entry">${t("goals.relation-ui.open-inbox")}</a>`));
  assert.doesNotMatch(html, /href="\/decisions"/);
  assert.match(html, /value="target" data-goal-name="Target"/);
  assert.ok(html.indexOf('value="target" data-goal-name') < html.indexOf('value="later" data-goal-name'));
  assert.match(html, /name="direction" required/);
  assert.match(html, /value="outgoing" selected/);
  assert.match(html, /value="incoming"/);
  for (const type of ["part_of", "depends_on", "conflicts_with", "mitigates", "extends", "replaces", "corrects", "invalidates", "migrates_from"]) {
    assert.match(html, new RegExp('option value="' + type + '"'));
  }
  assert.match(html, /Keep &quot;direction&quot; &lt;safe&gt;/);
  assert.match(html, /<span class="relation-kind">依赖<\/span>/);
  assert.match(html, /<span class="relation-kind">包含<\/span>/);
  assert.ok(html.trimEnd().endsWith('<aside data-decision-history="owner">Decision history</aside>'));
});

test("inactive relation retains reason and direction without writable controls; archived/read-only forms disappear", () => {
  const current = relationItem("current");
  const archived = relationItem("archived", "Archived target");
  archived.goal.archived_at = "2026-09-05";
  current.relations = [{ ...relRecord("old", "extends", "archived", "current"), state: "inactive" }];
  current.events = [{ type: "relation.deactivated", object_id: "old", reason: "No longer needed" }];
  const view = { goals: [current], archived_goals: [archived] };
  const html = relationRenderer.renderRelations(current, view);
  assert.match(html, /relation-inactive-history/);
  assert.match(html, /Archived target/);
  assert.match(html, /No longer needed/);
  assert.match(html, /data-select-goal="archived"/);
  assert.doesNotMatch(html, /data-relation-deactivate-open|data-relation-deactivate-form/);
  assert.match(html, /还没有其他目标可供关联/);
  current.relations = [relRecord("active", "depends_on", "current", "archived")];
  assert.doesNotMatch(relationRenderer.renderRelations(current, view, false), /<form|data-relation-deactivate-open/);
  current.goal.archived_at = "2026-09-05";
  assert.doesNotMatch(relationRenderer.renderRelations(current, view), /<form|data-relation-deactivate-open/);
  assert.equal(relationRenderer.renderRelationForm(current, view), "");
});

test("a goal title that resembles the empty editor's CSS class still gets a relation editor", () => {
  const current = relationItem("current"), target = relationItem("target", "My relation-editor-empty spike");
  const html = relationRenderer.renderRelations(current, { goals: [current, target], archived_goals: [] });
  assert.match(html, /<details[^>]+data-relation-editor\b/);
  assert.match(html, /<form[^>]+data-relation-form\b/);
});

test("FSS-36 relation form and rows preserve directions and show English controls beside original titles and reasons", () => {
  const current = relationItem("current", "用户标题");
  const other = relationItem("other", "另一个用户标题");
  current.relations = [relRecord("up", "depends_on", "current", "other"), relRecord("down", "part_of", "other", "current")];
  const view = { goals: [current, other], archived_goals: [] };
  const english = withGoalLocale("en", () => relationRenderer.renderRelationForm(current, view));
  assert.match(english, /data-relation-form/);
  assert.match(english, /data-live-form="relation-current"/);
  assert.match(english, /name="reason" rows="3" placeholder=/);
  assert.match(english, /另一个用户标题/);
  assert.match(english, /data-out-label="depends on" data-in-label="depended on by" data-description="Closing the goal on the left checks whether the goal on the right is complete/);
  assert.match(english, /data-out-label="mitigates" data-in-label="mitigated by"/);
  assert.doesNotMatch(english, /正在修改目标关联关系/);
  const rows = withGoalLocale("en", () => relationRenderer.renderRelations(current, view, false));
  assert.match(rows, /<span class="relation-kind">depends on<\/span>/);
  assert.match(rows, /<span class="relation-kind">contains<\/span>/);
  assert.match(rows, /Current goal → depends on → 另一个用户标题/);
  assert.match(rows, /Keep &quot;direction&quot; &lt;safe&gt;/);
  assert.match(withGoalLocale("zh", () => relationRenderer.renderRelationForm(current, view)), /正在修改目标关联关系/);
});

// Status & factors rendering (merged from tests/goals-status-ui.test.ts)
test("public status mounts prefer collection state, retain hooks and escape status labels", () => {
  const statusRenderer = goalsRenderers.status({ translate: t.text, escapeHtml, icon });
  for (const status of ["archived", "trashed"] as const) {
    const entry = { status, display_status: "continue" as const };
    assert.match(statusRenderer.renderVisibleGoalStatus(entry), new RegExp("goal-status--" + status));
    assert.equal(statusRenderer.visibleGoalStatusIcon(entry), renderStateRing({ state: status }));
  }
  const visible = statusRenderer.renderVisibleGoalStatus({ status: "executing", display_status: "waiting_user" }, 'data-state="current"', 'data-label="current"');
  assert.match(visible, /goal-status--waiting_user/);
  assert.match(visible, /data-state="current"/);
  assert.match(visible, /data-label="current"/);
  assert.match(visible, /需要你决定/);
  assert.equal(statusRenderer.visibleGoalStatusIcon({ status: "executing", display_status: "waiting_user" }), renderStateRing({ state: "answer" }));
  const html = statusRenderer.renderVisibleGoalStatus({ status: "executing", display_status: "waiting_user", status_label: 'Text "<unsafe>' });
  assert.match(html, /title="Text &quot;&lt;unsafe&gt;"/);
  assert.doesNotMatch(html, /<unsafe>/);
  assert.match(withGoalLocale("en", () => statusRenderer.renderStatus("archived")), /Archived/);
});

test("factors contribution keeps owner content, live counts and accessible tab relationships", () => {
  let captured: Parameters<GoalsFactorsPrimitives["renderFocusSectionDeck"]>[0] = [];
  const factorsRenderer = goalsRenderers.factors({
    translate: t.text, escapeHtml, icon,
    renderFocusSectionDeck: cards => { captured = cards; return cards.map(card => card.body).join(""); },
  });
  const html = factorsRenderer({ goal: { goal_id: 'goal"<x>' },
    relations: [{ state: "active" }, { state: "inactive" }],
  }, { relationsHtml: "<article>Relations + Decision history</article>", policyHtml: "<article>Policy owner</article>" });
  assert.deepEqual(captured.map(card => [card.key, card.count]), [["relations", 1], ["rules", undefined]]);
  for (const card of captured) {
    assert.ok(card.triggerAttributes?.includes('aria-controls="goal-factor-panel-' + card.key + '-goal&quot;&lt;x&gt;"'));
    assert.ok(card.bodyAttributes?.includes('aria-labelledby="goal-factor-tab-' + card.key + '-goal&quot;&lt;x&gt;"'));
    assert.ok(card.triggerAttributes?.includes('aria-selected="' + (card.key === "relations" ? "true" : "false") + '"'));
  }
  assert.match(captured[0]!.body, /Relations \+ Decision history/);
  assert.match(captured[1]!.body, /Policy owner/);
  assert.match(html, /关联与约束/);
});

test("D0013 a cancelled goal keeps the cancelled state and shared visual mark", () => {
  const statusRenderer = goalsRenderers.status({ translate: t.text, escapeHtml, icon });
  const entry = { status: "cancelled" as const, display_status: "cancelled" as const } as unknown as Parameters<typeof statusRenderer.renderVisibleGoalStatus>[0];
  assert.match(statusRenderer.renderVisibleGoalStatus(entry), /goal-status--cancelled/);
  assert.equal(statusRenderer.visibleGoalStatusIcon(entry), renderStateRing({ state: "cancelled" }));
});
