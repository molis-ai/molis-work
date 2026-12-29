import assert from "node:assert/strict";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { GOALS_PLUGIN_ID, goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { escapeHtml, t as text } from "@molis-ai/molis-work-plugin-sdk/ui";
import { LOCALE_COOKIE } from "@molis-ai/molis-work-app-local-host/testing";
import { LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import { pageText } from "./fixtures/page-text.js";
import { prepareGoalReview, webGoalReviews } from "./fixtures/project-review-entry.js";
import { openTestHome } from "./fixtures/test-home.js";
import { goalParts, goalsFirstPaint, readGoalsStage, type GoalStagePage } from "./fixtures/goals-stage.js";
import { withGoalLocale } from "./goals-page-mount.js";

async function projectOf(t: Parameters<typeof openTestHome>[0]) {
  const served = await openTestHome(t);
  const { reference, project_id } = await served.createProject("Requirements", [GOALS_PLUGIN_ID]);
  const actions = bindActionClient(served.host.actionClient(reference), () => ({
    actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id,
    permissions: ["goals:read", "goals:write"],
  }));
  const read = (goal_id: string) => readGoalsStage(served.origin + "/projects/" + project_id, { route_kind: "document", goal_id, view: "current" });
  const render = (page: GoalStagePage, locale: string) => {
    const html = goalParts(page, project_id, "Requirements", locale).document();
    assert.ok(html);
    return html;
  };
  return { actions, read, render };
}

// The document contract uses null for a failed acceptance lookup. Everything else comes from a real project read.
function withoutAcceptance(page: GoalStagePage) {
  const failed = structuredClone(page);
  failed.data!.selected!.document.acceptance = null;
  return failed;
}

function section(html: string, marker: string, end: string) {
  const start = html.indexOf(marker);
  const finish = html.indexOf(end, start);
  assert.ok(start >= 0 && finish > start, marker);
  return html.slice(start, finish);
}

test("GREV-03 a failed acceptance read never announces completion or an empty list, and a fresh read restores the facts", async t => {
  const { actions, read, render } = await projectOf(t);
  const requirement = { requirement_id: "local-source", statement: "Review the print proof", human_decision_required: true };
  for (const linked of [true, false]) {
    const goal_id = linked ? "PROOF" : "EMPTY";
    await actions.invoke(goalsActions.create, { goal_id, title: "Proof", idempotency_key: goal_id, ...(linked ? { requirements: [requirement] } : {}) });
    const failed = withoutAcceptance(await read(goal_id));
    const recovered = await read(goal_id);
    assert.equal(recovered.data!.selected!.document.acceptance?.requirements.length, linked ? 1 : 0);
    for (const locale of ["zh", "en", "ja"]) withGoalLocale(locale, () => {
      const html = render(failed, locale);
      const warning = text("goals.event-document-ui.requirements-not-read");
      for (const [marker, end] of [
        ["data-current-summary", "</div>"], ['data-event-panel="requirements"', 'class="event-actions"'],
        ["data-goal-policy-requirements", "</section>"], ['data-event-form="concern"', "</form>"],
        ['data-event-form="decision"', "</form>"],
      ] as const) assert.ok(section(html, marker, end).includes(warning), locale + " " + marker);
      assert.ok(!html.includes(text("goals.event-document-ui.requirements-satisfied-completion-still-needs-confirmation")));
      assert.ok(!html.includes(text("goals.event-document-ui.there-no-completion-requirements-yet")));
      assert.ok(section(html, "data-goal-requirement-progress", "</button>").includes(text("goals.event-document-ui.requirements-unavailable")));
      if (linked) assert.ok(section(html, 'data-event-form="concern"', "</form>").includes('value="' + requirement.requirement_id + '"'));
      assert.ok(html.includes("data-acceptance-review="));
      const restored = render(recovered, locale);
      assert.ok(!restored.includes(warning));
      const lead = section(restored, "data-current-summary", "</div>");
      const progress = section(restored, "data-goal-requirement-progress", "</button>");
      if (linked) {
        assert.ok(lead.includes(requirement.statement));
        assert.ok(progress.includes(text("goals.event-document-ui.done-total-satisfied", { done: 0, total: 1 })));
        assert.ok(restored.includes(text("goals.event-document-ui.needs-user-acceptance")));
      } else {
        assert.ok(lead.includes(text("goals.event-document-ui.add-completion-requirement")));
        assert.ok(progress.includes(text("goals.event-document-ui.not-defined")));
      }
    });
  }
  const question = "Approve this paper stock?";
  await actions.invoke(goalsActions.requestDecision, { goal_id: "PROOF", idempotency_key: "choose", purpose: "suggestion", question,
    options: [{ option_id: "yes", label: "Yes", impact: "Print" }, { option_id: "no", label: "No", impact: "Wait" }],
    scope: { requirement_ids: [requirement.requirement_id] } });
  const pending = render(withoutAcceptance(await read("PROOF")), "en");
  assert.ok(section(pending, "data-current-summary", "</div>").includes(question));
  assert.ok(section(pending, "data-current-summary", "</div>").includes('data-event-form-open="decision"'));
});

test("GREV-06 child progress counts only completed goals and keeps cancelled and archived rows dimmed", async t => {
  const { actions, read, render } = await projectOf(t);
  const parent_goal_id = "PRINT", children = ["PROOF", "POSTER", "LABEL"];
  await actions.invoke(goalsActions.create, { goal_id: parent_goal_id, title: "Print", idempotency_key: "print" });
  for (const goal_id of children) await actions.invoke(goalsActions.create, {
    goal_id, parent_goal_id, title: goal_id, outcome: "Printed", idempotency_key: "add-" + goal_id,
  });
  for (const [goal_id, kind] of [["PROOF", "complete"], ["POSTER", "cancel"]] as const) {
    const state = await actions.invoke(goalsActions.state, { goal_id });
    const closed = await actions.invoke(goalsActions.close, { goal_id, kind, reason: "Plan updated", result: "Proof delivered",
      expected_config_version: state.config.version, expected_agreement_version: state.agreement.version, idempotency_key: "close-" + goal_id });
    assert.equal(closed.work_status, kind === "complete" ? "completed" : "cancelled");
  }
  const verify = async (done: number, dimmed: string[]) => {
    const page = await read(parent_goal_id);
    for (const locale of ["zh", "en", "ja"]) withGoalLocale(locale, () => {
      const html = render(page, locale);
      const list = section(html, 'aria-labelledby="goal-children-PRINT"', "</section>");
      const summary = section(list, "<small>", "</small>");
      const expected = done ? text("goals.event-document-ui.child-count-done", { count: children.length, done }) : String(children.length);
      assert.equal(summary.slice("<small>".length), expected);
      assert.ok(section(html, 'class="child-progress ', "</header>").includes(
        text("goals.goal-state-explanation.done-total-child-goals-complete-each-goal-closes", { done, total: children.length })));
      for (const id of children) {
        const row = section(list, 'data-goal-open="' + id + '"', "</a>");
        assert.equal(row.includes("data-dimmed"), dimmed.includes(id), id);
      }
    });
  };
  await verify(1, ["PROOF", "POSTER"]);
  for (const archived of [true, false]) {
    for (const goal_id of children) await actions.invoke(goalsActions.archive, { goal_id, archived, idempotency_key: "archive-" + archived + goal_id });
    await verify(1, archived ? children : ["PROOF", "POSTER"]);
  }
  await actions.invoke(goalsActions.resume, { goal_id: "PROOF", reason: "Revise the print", idempotency_key: "revise" });
  await verify(0, ["POSTER"]);
});

async function planProject(t: Parameters<typeof openTestHome>[0]) {
  const served = await openTestHome(t);
  const { reference, project_id } = await served.createProject("Print run", [GOALS_PLUGIN_ID]);
  const actions = bindActionClient(served.host.actionClient(reference), () => ({
    project_id, actor_id: "runtime:tree", audit_actor_id: "runtime:tree:session", runtime_session_id: "session",
    audience: "agent", principal: { kind: "assistant" }, permissions: ["goals:read", "goals:write", "attention:write"],
  }));
  return { actions, project_id, served };
}

test("GREV-07 the plan shows each undecided goal's own requirements even when the first goal has none", async t => {
  const { actions, project_id, served } = await planProject(t);
  const goal = (id: string, title: string, requirements: { statement: string; human_decision_required?: boolean }[] = []) =>
    ({ item_id: id, kind: "goal" as const, operation: "create" as const, payload: { goal_id: id, title, requirements }, reason: "Print run", confidence: 1 });
  const setup = goal("SETUP", "Prepare paper");
  const proof = goal("PROOF", "Proof & sign", [
    { statement: "Check the text" }, { statement: "Sign the <proof>", human_decision_required: true },
  ]);
  const print = goal("PRINT", "Print edition", [{ statement: "Deliver 50 copies" }]);
  const { proposal } = await actions.invoke(goalsActions.treeSubmit, {
    summary: "Prepare the run", items: [setup, proof, print], idempotency_key: "submit-print-run",
  });
  const read = () => readGoalsStage(served.origin + "/projects/" + project_id, { collection: "current" });
  const verify = (page: GoalStagePage, remaining: typeof proof[]) => {
    for (const locale of ["zh", "en", "ja"]) withGoalLocale(locale, () => {
      const first = goalsFirstPaint(page, project_id, "Print run", locale).html;
      const refreshed = goalParts(page, project_id, "Print run", locale).refresh();
      for (const html of [first, refreshed]) {
        const form = section(html, 'data-goal-tree-proposal-id="' + proposal.proposal_id + '"', "</form>");
        const reading = section(form, text("goals.proposal-ui.view-completion-requirements"), "</details>");
        const groups = reading.split('class="goal-tree-proposal-acceptance"').slice(1);
        assert.equal(groups.length, remaining.length);
        for (const [index, item] of remaining.entries()) {
          const group = groups[index]!;
          assert.ok(section(group, "<h4>", "</h4>").includes(escapeHtml(item.payload.title)));
          const rows = group.split("<li>").slice(1);
          assert.equal(rows.length, item.payload.requirements.length);
          for (const [i, requirement] of item.payload.requirements.entries()) {
            assert.ok(rows[i]!.includes(escapeHtml(requirement.statement)));
            assert.equal(rows[i]!.includes(text("goals.proposal-ui.needs-user-acceptance")), requirement.human_decision_required === true);
          }
        }
      }
    });
  };
  verify(await read(), [proof, print]);
  assert.deepEqual((await actions.invoke(goalsActions.collection, {})).goals, []);
  const review = webGoalReviews(served.web, project_id);
  await review.submit(await review.prepare(goalsActions.treeDecide, {
    proposal_id: proposal.proposal_id, decisions: [{ item_id: proof.item_id, decision: "confirm" }], idempotency_key: "confirm-proof",
  }));
  const partial = await read();
  assert.deepEqual(partial.data!.collection.goals.map(item => item.goal.goal_id), [proof.payload.goal_id]);
  verify(partial, [print]);
});

test("GREV-08 a review names the proposed changes when reasons are absent and never records its labels as reasons", async t => {
  const { actions, project_id, served } = await planProject(t);
  const parent = "Print & deliver", child = "Sign the <proof>", reason = "Keep  the original text";
  const { proposal } = await actions.invoke(goalsActions.treeSubmit, {
    summary: "Organize the print run", idempotency_key: "plan-printing", items: [
      { item_id: "print", kind: "goal", operation: "create", payload: { goal_id: "PRINT", title: parent }, confidence: 1 },
      { item_id: "sign", kind: "goal", operation: "create", payload: { goal_id: "SIGN", title: child }, confidence: 1, reason },
      { item_id: "link", kind: "relation", operation: "create",
        payload: { from_goal_id: "SIGN", to_goal_id: "PRINT", type: "part_of" }, confidence: 1 },
    ],
  });
  const draft = { proposal_id: proposal.proposal_id, confirm_all_pending: true, idempotency_key: "accept-printing" };
  const reviews = (locale: "zh" | "en" | "ja") => webGoalReviews(new LocalHostHttpClient({
    origin: served.origin, controlToken: served.controlToken, fetch: (url, init) => {
      const headers = new Headers(init?.headers);
      headers.set("cookie", LOCALE_COOKIE + "=" + locale);
      return fetch(url, { ...init, headers });
    },
  }), project_id);
  const locales = ["zh", "en", "ja"] as const;
  for (const locale of locales) {
    const request = await reviews(locale).read(prepareGoalReview(goalsActions.treeDecide, draft));
    const words = pageText(locale, "goals");
    assert.deepEqual(request.requirements.map(row => row.id), ["print", "sign", "link"]);
    assert.ok(request.requirements.every(row => row.requires_person));
    assert.deepEqual(request.choices[0]!.accepts, ["print", "sign", "link"]);
    const [goal, explained, link] = request.requirements;
    assert.ok(goal!.statement.includes(parent));
    assert.ok(goal!.statement.includes(words("goals.proposal-presentation.no-reason")));
    assert.equal(explained!.statement, reason);
    assert.ok(link!.statement.includes(words("goals.proposal-ui.goal-child-becomes-child-parent", { child, parent })));
    assert.ok(link!.statement.includes(words("goals.proposal-presentation.no-reason")));
  }
  const snapshot = () => actions.invoke(goalsActions.snapshot, {});
  assert.deepEqual((await snapshot()).goals, []);
  const review = reviews("ja");
  await review.submit(await review.prepare(goalsActions.treeDecide, draft));
  const saved = (await actions.invoke(goalsActions.treeRead, { proposal_id: proposal.proposal_id })).proposals[0]!;
  assert.deepEqual(saved.items.map(item => item.reason), ["", reason, ""]);
  assert.deepEqual(saved.items.map(item => item.decision?.reason), ["", "", ""]);
  const state = await snapshot();
  assert.deepEqual(state.goals.map(goal => goal.title).sort(), [parent, child].sort());
  const relation = state.relations.find(row => row.from_goal_id === "SIGN" && row.to_goal_id === "PRINT");
  assert.ok(relation);
  assert.equal(relation.state, "active");
  assert.equal(relation.reason, "");
  const removal = await actions.invoke(goalsActions.treeSubmit, {
    summary: "Remove the link", idempotency_key: "plan-remove", items: [
      { item_id: "unlink", kind: "relation", operation: "deactivate", payload: { relation_id: relation.relation_id }, confidence: 1 },
    ],
  });
  const reject = { proposal_id: removal.proposal.proposal_id, decisions: [{ item_id: "unlink", decision: "reject" }], idempotency_key: "keep-link" };
  for (const locale of locales) {
    const request = await reviews(locale).read(prepareGoalReview(goalsActions.treeDecide, reject));
    const words = pageText(locale, "goals");
    const [item] = request.requirements;
    assert.ok(item!.statement.includes(words("goals.proposal-ui.remove-parent", { child, parent })));
    assert.ok(item!.statement.includes(words("goals.proposal-presentation.no-reason")));
    assert.deepEqual(request.choices[0]!.returns, ["unlink"]);
  }
  await review.submit(await review.prepare(goalsActions.treeDecide, reject));
  const rejected = (await actions.invoke(goalsActions.treeRead, { proposal_id: reject.proposal_id })).proposals[0]!.items[0]!;
  assert.equal(rejected.decision?.decision, "rejected");
  assert.equal(rejected.decision.reason, "");
  assert.equal(rejected.reason, "");
  assert.deepEqual((await snapshot()).relations, state.relations);
});
