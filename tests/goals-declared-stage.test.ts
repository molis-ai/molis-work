import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PresentationValues } from "@molis-ai/molis-work-contracts/platform/presentation";
import { createGoalsActionHandlers, GOALS_PLUGIN_ID, goalsActions } from "@molis-ai/molis-work-plugin-goals";
import type { MolisWorkWebView } from "@molis-ai/molis-work-app-workbench";
import { openTestHome } from "./fixtures/test-home.js";
import { goalApplicationOf } from "./fixtures/goal-application.js";
import { goalsFirstPaint, goalParts, readGoalsStage, frozenGoalsStage } from "./fixtures/goals-stage.js";

test("RAC-2682 the Goals browser refresh renders the current collection without wrapping another document", () => {
  const view = JSON.parse(readFileSync(new URL("./fixtures/goals-page-golden/view.json", import.meta.url), "utf8")) as MolisWorkWebView & { goals: Array<{ goal: { goal_id: string } }> };
  for (const [selection, goalId] of [["current", "V1"], ["archive", "GRAPH"], ["trash", "AUTO-CONNECT"]] as const) {
    const html = goalParts(frozenGoalsStage(view, selection, goalId), "golden", "Golden").refresh();
    assert.doesNotMatch(html, /<(?:!doctype\b|\/?(?:html|head|body)\b)/iu);
    assert.match(html, /^\s*<div data-refresh-tree-chrome/u);
    assert.match(html, new RegExp(String.raw`<section data-document-pane><section data-goal-surface data-work-surface="${GOALS_PLUGIN_ID}">`, "u"));
    assert.match(html, new RegExp('data-goal-view="' + goalId + '"', "u"));
    assert.match(html, /<dialog[^>]+data-create-dialog/u);
    assert.match(html, /<script id="molis-work-data" type="application\/json">/u);
    assert.match(html, /<\/script>\s*$/u);
  }
});

test("RAC-2682 SSC-14 IUI-03 the declared stage reads the same presentation states as values without another collection read", async t => {
  const served = await openTestHome(t);
  const project = await served.createProject("Goals stage", [GOALS_PLUGIN_ID]);
  const response = await fetch(`${served.origin}/projects/${project.project_id}/api/plugins/${GOALS_PLUGIN_ID}/goals`, {
    method: "POST", headers: { origin: served.origin, "content-type": "application/json", "x-molis-work-control-token": served.controlToken,
      "x-molis-work-idempotency-key": randomUUID() },
    body: JSON.stringify({ title: "Declared stage selection", idempotency_key: randomUUID(),
      acceptance_criteria: ["Check the new result"] }),
  });
  assert.equal(response.status, 201, await response.clone().text());
  const { goal } = await response.json() as { goal: { goal_id: string } };
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: project.project_id, permissions: ["goals:read"] };
  const actions = bindActionClient(served.host.actionClient(project.reference), () => caller);
  const command = bindActionClient(served.host.actionClient(project.reference), () => ({ ...caller, permissions: ["goals:read", "goals:write"] }));
  const subjects = ["WAITING-CHOICE", "WAITING-ACCEPTANCE"].map(id => ({ kind: "goal", id }));
  for (const { id } of subjects) await command.invoke(goalsActions.create, { goal_id: id, title: id, idempotency_key: "create-" + id,
    requirements: [{ requirement_id: "human-" + id, statement: "People accept the deliverable", human_decision_required: true }] });
  const ask = (index: number, purpose: "suggestion") => command.invoke(goalsActions.requestDecision, {
    goal_id: subjects[index]!.id, idempotency_key: "decision-" + index, purpose, question: "Proceed with the work?",
    options: [{ option_id: "yes", label: "Yes", impact: "Proceed" }, { option_id: "no", label: "No", impact: "Revise" }], scope: { requirement_ids: ["human-" + subjects[index]!.id] },
  });
  // The first waits on a choice; the second only on the person's acceptance, which the platform holds (its requirement needs the person).
  await ask(0, "suggestion");
  const before = await actions.invoke(goalsActions.collection, {});
  const document = await actions.invoke(goalsActions.document, { goal_id: goal.goal_id });
  const stage = await actions.invoke(goalsActions.stage, { goal_id: goal.goal_id });
  assert.deepEqual(stage.collection, before);
  assert.deepEqual(stage.presentation_states.map(row => row.goal_id).sort(), before.goals.map(row => row.goal.goal_id).sort());
  assert.ok(stage.collection.goals.every(row => !Object.hasOwn(row, "presentation_status")));
  const { items: values } = await actions.invoke<{ subjects: typeof subjects; fields: string[] }, PresentationValues>(
    { capability_id: "goals.presentation.values" } as ActionDefinition<{ subjects: typeof subjects; fields: string[] }, PresentationValues>, { subjects, fields: ["status"] });
  const states = new Map(stage.presentation_states.map(row => [row.goal_id, row.status]));
  assert.deepEqual(subjects.map(subject => states.get(subject.id)), ["pending_decision", "pending_acceptance"]);
  for (const { id } of subjects) {
    const { acceptance } = await actions.invoke(goalsActions.document, { goal_id: id });
    assert.ok(acceptance);
    assert.deepEqual(stage.presentation_states.find(row => row.goal_id === id)?.requirements,
      { satisfied: acceptance.counts.satisfied, total: acceptance.counts.total });
  }
  assert.deepEqual(values.map(item => item.values?.status), subjects.map(subject => states.get(subject.id)));
  assert.deepEqual((await actions.invoke(goalsActions.stage, { goal_id: subjects[1]!.id })).presentation_states, stage.presentation_states);
  assert.equal(stage.selected?.goal_id, goal.goal_id);
  assert.deepEqual(stage.selected?.document, document);
  assert.match(stage.selected!.review_version, /^[a-f0-9]{64}$/u);
  assert.deepEqual(stage.presentation, { title: "Declared stage selection · Molis Work", collection: "current", open_stage: true,
    address_item: { item_id: goal.goal_id, title: "Declared stage selection" } });
  assert.equal(stage.selection, "current");
  assert.deepEqual(await actions.invoke(goalsActions.collection, {}), before, "reading the stage leaves the owner facts unchanged");
  // ExtensionHost runs Goals in a child process (113-5); verify the read-count invariant directly on the real production
  // Goals handlers over the same partition store, and verify the ExtensionHost stage response beside it.
  await served.host.withProject(project.reference, runtime => {
    const app = goalApplicationOf(runtime);
    const read = app.goalEvents.readState;
    let stateReads = 0, goalReads = 0;
    const mock = t.mock.method(app.goalEvents, "readState", function (this: typeof app.goalEvents, ...input: Parameters<typeof read>) {
      if (input[0] === project.project_id) stateReads++;
      return read.apply(this, input);
    });
    try {
      const snapshot = () => app.snapshot(project.project_id);
      const events = () => app.ownedEvents(project.project_id);
      const handlers = createGoalsActionHandlers({
        events: app.goalEvents, acknowledgements: app.goalAcknowledgements, projectId: project.project_id,
        board: { initializeBoard: input => app.initializeBoard(input) },
        collection: { snapshot, events, goals: app.goalQueries, inputs: app.goalInputs, eventWork: app.goalEvents },
        readSearchHeaders: app.goalsQuery.searchHeaders,
        readGoal: goalId => { goalReads++; return app.goalQueries.getGoal(project.project_id, goalId); },
        readContract: goalId => app.goalQueries.readGoalContract(project.project_id, goalId),
        deliverables: {
          ledger: { query: { get: () => null, list: () => [], history: () => [] }, commands: { put: () => { throw new Error("unused"); }, remove: () => null } },
          read: fn => fn(), write: async (_c, fn) => fn(), invalidate: () => {}, changed: () => undefined,
          readArtifact: async () => null, pin: async () => { throw new Error("unused"); }, pinnableKinds: async () => [],
        },
        materials: { readMaterial: async () => { throw new Error("unused"); }, pinned: async () => { throw new Error("unused"); } },
        history: { snapshot, journalEvents: events },
        planning: { planning: app.goals.planning },
        lifecycle: { lifecycle: app.goals.lifecycle, trashedPage: app.goalsQuery.trashedPage, setActiveGoal: (...args) => app.goals.commands.setActiveGoal(...args), eventCursor: () => app.goalsStore.eventCursor(project.project_id) },
        configuration: { commands: app.goals.commands, query: app.goalsQuery, eventCursor: () => app.goalsStore.eventCursor(project.project_id) },
        tree: { submitGoalTreeProposal: input => app.goalTreeSubmission.submitGoalTreeProposal(input), listGoalTreeProposals: query => app.goalTree.listGoalTreeProposals(query),
          checkGoalTreeProposal: input => app.goalTreeCheck.checkGoalTreeProposal(input), decideGoalTreeProposal: input => app.goalTreeDecision.decideGoalTreeProposal(input) },
      });
      const collectionHandler = handlers.find(handler => handler.capability_id === goalsActions.collection.capability_id)!;
      const stageHandler = handlers.find(handler => handler.capability_id === goalsActions.stage.capability_id)!;
      const execution = { ...caller, beforeEffect: async () => {} };
      collectionHandler.handle(execution, {});
      const collectionReads = stateReads;
      assert.ok(collectionReads >= subjects.length);
      stateReads = 0;
      const missing = stageHandler.handle(execution, { goal_id: "missing-stage-goal" }) as { selected: unknown };
      assert.equal(missing.selected, null);
      assert.equal(stateReads, collectionReads, "stage capture takes no additional event-state reads for unselected Goals");
      const namesHandler = handlers.find(handler => handler.capability_id === goalsActions.linkSubjects.capability_id)!;
      goalReads = 0;
      const named = namesHandler.handle(execution, { ids: [goal.goal_id] }) as { objects: Array<{ id: string }> };
      assert.deepEqual(named.objects.map(item => item.id), [goal.goal_id]);
      assert.equal(stateReads, collectionReads, "Naming reads the title and collection membership without reloading event history");
      assert.equal(goalReads, 1, "BL-986: naming a current Goal reads it once, not once to check it and again for its title");
      assert.deepEqual(namesHandler.handle(execution, { ids: ["missing-stage-goal", goal.goal_id] }), {
        objects: [{ id: goal.goal_id, title: "Declared stage selection", open: { surface: GOALS_PLUGIN_ID, id: goal.goal_id } }],
      });
    } finally {
      mock.mock.restore();
    }
  });
  assert.equal((await actions.invoke(goalsActions.stage, { goal_id: "missing-stage-goal" })).selected, null);
  assert.equal((await actions.invoke(goalsActions.stage, { goal_id: goal.goal_id, collection: "trash" })).selected, null,
    "a Goal outside the requested collection is not selected; the page route supplies its original 404 body");
  const untrusted = { goal_id: goal.goal_id, project_id: "another-project", actor_id: "another-person" };
  // Request input cannot replace the trusted scope or actor: both are dropped (W1-b), and the read is the caller's own.
  assert.deepEqual(await actions.invoke(goalsActions.stage, untrusted as never), await actions.invoke(goalsActions.stage, { goal_id: goal.goal_id }));
  const other = await served.createProject("Other Goals stage", [GOALS_PLUGIN_ID]);
  const otherActions = bindActionClient(served.host.actionClient(other.reference), () => ({ ...caller, project_id: other.project_id }));
  const outside = await otherActions.invoke(goalsActions.stage, { goal_id: goal.goal_id });
  assert.equal(outside.selected, null);
  assert.equal(outside.collection.goals.some(item => item.goal.goal_id === goal.goal_id), false);
  assert.equal(outside.presentation_states.some(item => subjects.some(subject => subject.id === item.goal_id)), false);
  const denied = bindActionClient(served.host.actionClient(project.reference), () => ({ ...caller, permissions: [] }));
  await assert.rejects(denied.invoke(goalsActions.stage, { goal_id: goal.goal_id }), { code: "actions.forbidden" });
  const pageResponse = await fetch(`${served.origin}/projects/${project.project_id}/goals/${goal.goal_id}`);
  assert.equal(pageResponse.status, 200);
  const html = await pageResponse.text();
  const base = `${served.origin}/projects/${project.project_id}`;
  const initial = await readGoalsStage(base, { collection: "current", goal_id: goal.goal_id });
  const goalsHtml = goalsFirstPaint(initial, project.project_id, "Goals stage").html;
  assert.doesNotMatch(html, /<section[^>]+data-goal-canvas-shell(?=[\s>])/u, "SLIM-06: the Goals canvas belongs to its browser frame and stays outside the shell DOM");
  assert.equal((goalsHtml.match(/data-goal-canvas-shell(?=[\s>])/g) ?? []).length, 1, "the actual Runtime stage is not drawn again from the catalog");
  assert.match(html, /<title>Declared stage selection · Molis Work<\/title>/);
  assert.match(html, new RegExp(String.raw`data-desktop-surface="${GOALS_PLUGIN_ID}"`));
  assert.match(html, /data-board-view="current"/);
  const chip = (page: string, goalId: string) => page.match(new RegExp('data-goal-id="' + goalId + '"[^>]*>[\\s\\S]*?class="mw-presentation mw-presentation--chip"([\\s\\S]*?)</div>', "u"))?.[1] ?? "";
  assert.match(chip(goalsHtml, subjects[0]!.id), /待决定|Needs your decision/u);
  assert.match(chip(goalsHtml, subjects[1]!.id), /待验收|Awaiting acceptance/u);
  // The criterion's words are on the platform's requirement list (contract-design §10).
  const listed = await served.host.withProject(project.reference, runtime => goalApplicationOf(runtime).acceptanceView(project.project_id, goal.goal_id));
  const requirement = listed.requirements.find(row => row.statement === "Check the new result");
  assert.ok(requirement, "the web form's criterion has an original requirement ID");
  await command.invoke(goalsActions.requestDecision, { goal_id: goal.goal_id, idempotency_key: "later-request", purpose: "suggestion", question: "Wait for a decision?",
    options: [{ option_id: "yes", label: "Yes", impact: "Proceed" }, { option_id: "no", label: "No", impact: "Revise" }], scope: { requirement_ids: [requirement.id] } });
  const refreshed = await readGoalsStage(base, { route_kind: "refresh", goal_id: subjects[0]!.id });
  assert.match(chip(goalParts(refreshed, project.project_id, "Goals stage").refresh(), goal.goal_id), /待决定|Needs your decision/u, "the refresh reads the new state of a now unselected Goal");
  assert.ok(goalsHtml.includes('id="molis-work-data"'), "the browser client places the Goals bootstrap inside its own frame");
  assert.doesNotMatch(html, /id="molis-work-data"/u);
  const initialIndex = html.indexOf("data-plugin-initial");
  assert.ok(initialIndex >= 0 && initialIndex < html.indexOf("/assets/molis-work-workbench.js"));

  const goal_id = goal.goal_id;
  await command.invoke(goalsActions.archive, { goal_id, archived: true, reason: "Keep for reference", idempotency_key: randomUUID() });
  for (const trashed of [true, false]) {
    await command.invoke(goalsActions.trash, { goal_id, trashed, reason: "Sort past projects", idempotency_key: randomUUID() });
    const { collection, selected } = await actions.invoke(goalsActions.stage, { collection: trashed ? "trash" : "archive", goal_id });
    assert.equal(selected?.goal_id, goal_id);
    assert.deepEqual([collection.goals, collection.archived_goals, collection.trashed_goals].map(list => list.some(item => item.goal.goal_id === goal_id)),
      [false, !trashed, trashed], "restoring a trashed archive returns it to the archive only");
    const collectionName = trashed ? "trash" : "archive";
    for (const refresh of [false, true]) {
      const page = await readGoalsStage(base, refresh ? { route_kind: "refresh", collection: collectionName } : { collection: collectionName });
      const list = page.data;
      assert.ok(list);
      const rows = collectionName === "archive" ? list.collection.archived_goals : list.collection.trashed_goals;
      assert.ok(rows.some(row => row.goal.goal_id === goal_id));
      assert.equal(list.selected, null);
      assert.equal(list.artifact_subject_id, null);
      assert.doesNotMatch(goalParts(page, project.project_id, "Goals stage").refresh(), /class="archive-empty"|data-goal-view=/u);
    }
  }
});
