import assert from "node:assert/strict";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { GOALS_PLUGIN_ID, goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { t as text } from "@molis-ai/molis-work-plugin-sdk/ui";
import { openTestHome } from "./fixtures/test-home.js";
import { goalParts, readGoalsStage, type GoalStagePage } from "./fixtures/goals-stage.js";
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
