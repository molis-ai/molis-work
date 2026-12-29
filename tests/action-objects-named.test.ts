import assert from "node:assert/strict";
import test from "node:test";
import { actionInputSubject, actionResultSubject, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { githubIntegrationManifest } from "@molis-ai/molis-work-integration-catalog";
import { shelfActions, shelfManifest } from "@molis-ai/molis-work-module-shelf/surface";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { feedManifest } from "@molis-ai/molis-work-plugin-feed";
import { gitManifest } from "@molis-ai/molis-work-plugin-git";
import { goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { inboxManifest } from "@molis-ai/molis-work-plugin-inbox";
import { issuesManifest } from "@molis-ai/molis-work-plugin-issues";
import { pagesManifest } from "@molis-ai/molis-work-plugin-pages";
import { scheduleManifest } from "@molis-ai/molis-work-plugin-schedule";
import { todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { manifestAdvisories } from "@molis-ai/molis-work-plugin-sdk";

/** What the platform says a finished call was about: the object it made or changed, or none, and the one it was asked about. */
type Named = readonly [made: string | null, asked: string | null];
const named = (subject: { kind: string; id: string } | null | undefined) => subject ? `${subject.kind}:${subject.id}` : null;
const of = (manifest: { actions?: readonly ActionDefinition[] }) => (capability_id: string, input: object, output: object): Named => {
  const definition = manifest.actions!.find(item => item.capability_id === capability_id);
  assert.ok(definition, `${capability_id} is declared`);
  return [named(actionResultSubject(definition.action, input, output)?.subject), named(actionInputSubject(definition.action, input))];
};
const same = (subject: string): Named => [subject, subject], NONE: Named = [null, null];

test("122-3 a command on one object says which, also where its answer names none", () => {
  const feed = of(feedManifest), coding = of(codingManifest), goals = of(goalsManifest), pages = of(pagesManifest);
  assert.deepEqual(feed("feed.items.disposition", { item_id: "i1", disposition: "saved" }, { item: { item_id: "i1", revision: 3 } }), same("feed_item:i1"));
  assert.deepEqual(feed("feed.items.promote", { item_id: "i1" }, { item: { item_id: "i1" }, goal_id: "g1", created: true }), same("feed_item:i1"));
  assert.deepEqual(feed("feed.items.admit", { item_id: "i1" }, { entry_id: "e1", status: "open", revision: 1, created: true }), same("feed_item:i1"));
  assert.deepEqual(feed("feed.sources.stop", { source_id: "s1" }, { stopped: true }), same("source:s1"));
  assert.deepEqual(feed("feed.sources.schedule", { source_id: "s1", mode: "manual" }, { source: { source_id: "s1" } }), same("source:s1"));
  assert.deepEqual(coding("coding.runs.start", { session_id: "c1", task: "Fix it" }, { run: { ref: { session_id: "x1", run_id: "r1" } }, cleared_input_revision: 2 }), same("coding_session:c1"));
  assert.deepEqual(coding("coding.runs.control", { session_id: "c1", run_id: "r1", kind: "stop" }, { accepted: true }), same("coding_session:c1"));
  assert.deepEqual(coding("coding.executor.run.control", { session_id: "c1", run_id: "r1", kind: "stop" }, { accepted: true }), same("coding_session:c1"));
  assert.deepEqual(goals("goals.relations.add", { from_goal_id: "g1", to_goal_id: "g2", type: "depends_on" }, { relation_id: "l1" }), same("goal:g1"));
  assert.deepEqual(goals("goals.tree.decide", { proposal_id: "p1", decisions: [] }, { proposal: { proposal_id: "p1" } }), same("goal-tree-proposal:p1"));
  assert.deepEqual(pages("pages.comments.append", { page_id: "d1", body: "Why?" }, { thread: { thread_id: "t1", page_id: "d1" } }), same("pages_document:d1"));
  assert.deepEqual(pages("pages.comments.reply", { subject_id: "d1", thread_id: "t1" }, { thread: { thread_id: "t1", page_id: "d1" } }), same("pages_document:d1"));
});

test("122-3 a command that makes an object says which from its answer", () => {
  assert.deepEqual(of(feedManifest)("feed.sources.register", { url: "https://example.com/feed" }, { source: { source_id: "s2" }, registered: true }), ["source:s2", null]);
  assert.deepEqual(of(codingManifest)("coding.executor.session.open", { title: "Fix it" }, { session_id: "c2", runtime_session_id: "r2" }), ["coding_session:c2", null]);
  assert.deepEqual(of(codingManifest)("coding.onboarding.take", { request_id: "q1" }, { open: { item_id: "c3", title: "Start" } }), ["coding_session:c3", null]);
  assert.deepEqual(of(todoManifest)("todo.onboarding.draft", { request_id: "q1" }, { batch: { batch_id: "b1", revision: 1 } }), ["todo_batch:b1", null]);
  const shelf = of({ actions: [...shelfManifest.actions!, ...Object.values(shelfActions)] as ActionDefinition[] });
  assert.deepEqual(shelf("shelf.items.admit", { text: "Tape" }, { item: { item_id: "m1" } }), ["shelf_item:m1", null]);
  assert.deepEqual(shelf("shelf.results.receive", { reference: { version_uuid: "a1" } }, { item: { item_id: "m1" }, snapshot: {} }), ["shelf_item:m1", null]);
  assert.deepEqual(shelf("shelf.items.use-material", { item_id: "m1" }, { item: { item_id: "m2" } }), ["shelf_item:m2", "shelf_item:m1"], "made out of another, which stays");
  assert.deepEqual(shelf("shelf.jobs.generate", { recipe: "summary", item_id: "m1" }, { job: { job_id: "j1" }, result: null }), [null, "shelf_item:m1"], "nothing is made before the job ends");
  assert.deepEqual(shelf("shelf.jobs.cancel", { job_id: "j1" }, { job: { job_id: "j1" } }), NONE);
});

test("122-3 an id of something else is not taken for the kind the action is listed under", () => {
  assert.deepEqual(of(scheduleManifest)("schedule.others.stop", { source: "feed", id: "s1" }, { stopped: true }), NONE, "another plugin's timed work");
  assert.deepEqual(of(goalsManifest)("goals.tree.submit", { root_goal_id: "g1" }, { proposal: { proposal_id: "p1" } }), NONE, "a proposal is no goal yet");
  assert.deepEqual(of(issuesManifest)("issues.cancel_capture", { draft_id: "x1" }, { saved_id: "n1" }), NONE, "the record it had become stays as it was");
  assert.deepEqual(of(inboxManifest)("inbox.judgment.slots.change", { use_id: "u", slot_id: "k", enabled: false }, { use_id: "u", slots: [] }), NONE, "a rule is no entry");
  assert.deepEqual(of(gitManifest)("git.pulls.send", { id: "n1", version: 1 }, { send: { id: "n1" } }), same("git_send:n1"), "a send stays an object of its own");
  assert.deepEqual(of(gitManifest)("git.pulls.ask", { workspace_id: "w1" }, { send: { id: "n1" } }), ["git_send:n1", null], "what is asked for is one");
  assert.deepEqual(of(gitManifest)("git.prepare-operation", { workspace_id: "w1" }, { review_id: "v1" }), NONE);
  assert.deepEqual(of(githubIntegrationManifest)("github.issue.comment", { owner: "o", repository: "r", number: 1, body: "Hi" }, { id: "x9", url: "https://example.com" }), NONE, "a comment at an outside service is no connector");
});

// A work's "done" notice goes quiet once a result of it is gone, taken for the person's own doing: what the command itself took away is none.
test("122-3 a command that takes its object away names it and keeps no result to open", () => {
  const shelf = of({ actions: Object.values(shelfActions) as ActionDefinition[] });
  assert.deepEqual(of(feedManifest)("feed.sources.delete", { source_id: "s1", history_decision: "retain_history" }, { source: { source_id: "s1" }, history_decision: "retain_history" }), [null, "source:s1"]);
  assert.deepEqual(shelf("shelf.items.delete", { item_id: "m1" }, { deleted: true }), [null, "shelf_item:m1"]);
  assert.deepEqual(shelf("shelf.items.hide", { item_id: "m1" }, { hidden: true }), [null, "shelf_item:m1"]);
});

test("122-3 an author is told of just the commands from which the platform reads no object", () => {
  const id = { type: "string" }, object = (properties: object) => ({ type: "object", properties }), subject = { kind: "note", id: "n1" }, about = object({ subject: object({ kind: id, id }) });
  const base = { kind: "operation", effect: "local_write", subject_kinds: ["note"], input_schema: object({ text: id }), output_schema: object({ saved: { type: "boolean" } }) };
  const told = (action: object, operation = "command") => manifestAdvisories({ actions: [{ capability_id: "notes.save", operation, action: { ...base, ...action } }] }).map(note => [note.code, note.path]);
  const cases: [action: object, input: object, output: object][] = [
    [{}, { text: "a" }, { saved: true }],
    [{ output_schema: object({ note: object({ id }), copy: object({ id }) }) }, {}, { note: { id: "n1" }, copy: { id: "n2" } }],
    [{ input_schema: about }, { subject }, { saved: true }],
    [{ subject_kinds: ["note", "folder"], input_schema: object({ id }) }, { id: "n1" }, { saved: true }],
    [{ subject_kinds: ["note", "folder"], output_schema: about }, {}, { subject }],
    [{ subject_kinds: ["folder", "note"], result_subject: { kind: "note", id: "subject.id" }, output_schema: about }, {}, { subject }],
    [{ subject_kinds: ["folder", "note"], result_subject: { kind: "other", id: "subject.id" }, output_schema: about }, {}, { subject }],
    [{ result_subject: { id: "note_id" }, output_schema: object({ note_id: id }) }, {}, { note_id: "n1" }],
    [{ input_subject: { id: "text" } }, { text: "n1" }, { saved: true }],
    [{ input_subject: { id: "subject.id" }, input_schema: about }, { subject }, { saved: true }],
    [{ input_schema: object({ id }) }, { id: "n1" }, { saved: true }],
    [{ input_schema: object({ id }), removes_subject: true }, { id: "n1" }, { saved: true }],
    [{ output_schema: object({ note: object({ id }) }) }, {}, { note: { id: "n1" } }],
    [{ output_schema: { $ref: "#/$defs/note", $defs: { note: object({ id }) } } }, {}, { id: "n1" }],
  ];
  for (const [declared, input, output] of cases) {
    const action = { ...base, ...declared } as unknown as ActionDefinition["action"], read = Boolean(actionResultSubject(action, input, output) ?? actionInputSubject(action, input));
    assert.deepEqual(told(declared), read ? [] : [["unnamed-action-object", `actions[0].action.${action.subject_kinds.length > 1 ? "subject_kinds" : "result_subject"}`]], JSON.stringify(declared));
  }
  assert.equal(told({ output_schema: { type: "object" } }).length, 1, "an open answer says nothing outright");
  // Said outright: none of its objects, or several at once. What only reads changes none.
  for (const said of [{ result_subject: false }, { subject_kinds: [] }, { kind: "navigation" }, { effect: "read" }]) assert.deepEqual(told(said), [], JSON.stringify(said));
  assert.deepEqual(told({ kind: "query" }, "query"), []);
  // An author's unfinished file is read all the same.
  for (const actions of [null, "x", [null, 1, {}, { operation: "command", action: null }]]) assert.deepEqual(manifestAdvisories({ actions }), []);
});
