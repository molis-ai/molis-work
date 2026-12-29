import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInContext } from "node:vm";
import { codingModule } from "./coding-piece.js";
import { codingPageView, typeIn } from "./fixtures/coding-page-view.js";
import type { MiniElement } from "./fixtures/mini-element.js";

function page(locale: string) {
  const { ctx, q, root, words, lifetime } = codingPageView(locale);
  let current = "session";
  const messages: unknown[] = [];
  const run = { phase: "running", ref: { run_id: "run" } };
  const node = { id: "step-1", state: "running", reports: [{ note: "Work in progress" }] };
  const board = { taskboard_id: "board", plan: 1, version: 4, nodes: [node] };
  const entry = { run_id: "run", revision: 2, board, plan: { content: { title: "Plan", steps: [{ title: "Step A", acceptance: "Check the result" }] } } };
  const ports = { lifetime, q, translate: words, current: () => current, status: (message: unknown) => messages.push(message) };
  return { ctx, words, q, root, messages, run, entry, ports, switchTo: (id: string) => { current = id; } };
}

const plan = codingModule("plan-progress");
function progress(locale = "zh") {
  const { ctx, words, messages, ports, run, entry, root, switchTo } = page(locale);
  const changes: unknown[] = [], reply = Promise.withResolvers<{ told: boolean }>();
  const client = runInContext(plan, ctx).planProgress({ ...ports, now: () => ({}), word: (value: string) => value, tasks: () => undefined,
    change: async (change: unknown) => { changes.push(structuredClone(change)); return reply.promise; },
    refresh: async () => { entry.board.version++; client.render(run, entry, true, true); },
  });
  const card: MiniElement = client.render(run, entry, true, true);
  root.append(card);
  const edit = (key: string) => {
    card.querySelectorAll("button").find(button => button.title === words(key))!.click();
    return card.querySelector("form")!.querySelectorAll("input");
  };
  const fields = edit("coding.board.progress-edit");
  typeIn(fields[0]!, "45");
  typeIn(fields[1]!, "Initial basis");
  const submit = () => card.querySelector("form")!.dispatchEvent({ type: "submit" });
  submit();
  return { card, reply, changes, fields, messages, edit, submit, words, switchTo };
}

for (const locale of ["zh", "en", "ja"]) test("Coding B5: the step keeps later input, including a return to identical text — " + locale, async () => {
  const { card, reply, changes, fields, messages, submit, words } = progress(locale);
  submit();
  typeIn(fields[1]!, "Later basis");
  if (locale === "ja") typeIn(fields[1]!, "Initial basis");
  reply.resolve({ told: false });
  await setImmediate();
  assert.deepEqual(changes, [{ kind: "progress", node: "plan-1.step-1", progress: 0.45, basis: "Initial basis" }]);
  assert.equal(card.querySelector("form")?.querySelectorAll("input")[1], fields[1]);
  const later = locale === "ja" ? "Initial basis" : "Later basis";
  assert.equal(fields[1]!.value, later);
  assert.deepEqual(messages, [words("common.board.saved") + " " + words("common.board.newer")]);
  submit();
  await setImmediate();
  assert.equal(changes.length, 2);
  assert.deepEqual(changes[1], { kind: "progress", node: "plan-1.step-1", progress: 0.45, basis: later });
  assert.equal(card.querySelector("form"), null);
});

test("Coding B5: a late progress result keeps the newly opened estimate and needs another deliberate submit", async () => {
  const { reply, card, edit, changes, submit, messages, words } = progress();
  const next = edit("coding.board.estimate");
  typeIn(next[0]!, "3");
  typeIn(next[1]!, "The remaining case");
  reply.resolve({ told: true });
  await setImmediate();
  assert.deepEqual(messages, [words("common.board.told")]);
  assert.equal(card.querySelector("form")?.querySelectorAll("input")[1], next[1]);
  assert.equal(changes.length, 1);
  assert.equal(card.querySelector("[type=submit]")?.disabled, false);
  submit();
  await setImmediate();
  assert.deepEqual(changes[1], { kind: "estimate", node: "plan-1.step-1", story_points: 3, reason: "The remaining case" });
});

test("Coding B5: a failed change keeps the current words, an old session's status stays there", async () => {
  const failed = progress();
  typeIn(failed.fields[1]!, "Different reason");
  failed.reply.reject(new Error("offline"));
  await setImmediate();
  assert.equal(failed.card.querySelector("form")?.querySelectorAll("input")[1]?.value, "Different reason");
  assert.equal(failed.card.querySelector("[type=submit]")?.disabled, false);
  assert.equal(failed.messages.length, 1);
  const left = progress();
  left.switchTo("other");
  left.reply.resolve({ told: true });
  await setImmediate();
  assert.deepEqual(left.messages, []);
});

const steps = codingModule("steps");

async function report(locale = "zh", unknown = false) {
  const { ctx, ports, q, words, run, entry } = page(locale);
  run.phase = "completed";
  const node = { ...entry.board.nodes[0]!, state: "succeeded", unknown_outcome: unknown };
  const board = { ...entry.board, nodes: [node] };
  const slot = (name: string) => q("[data-coding-step-" + name + "]");
  const posts: object[] = [];
  const verdict = { status: "needs-work", notes: "Earlier reason", revision: 1, taskboard_id: board.taskboard_id, board_version: board.version };
  const client = runInContext(steps, ctx).stepReports({ ...ports, refresh: async () => {},
    api: async (path: string, method: string, body: { action: string; notes: string }) => {
      if (method === "POST") {
        assert.equal(path, "/sessions/session/runs/run/steps/step-1");
        posts.push(structuredClone(body));
        verdict.status = body.action;
        verdict.notes = body.notes;
        return { verdict };
      }
      assert.equal(path, "/sessions/session");
      return { runs: [run], round_plans: [{ ...entry, board, verdicts: { "step-1": { ...verdict } } }] };
    } });
  const open = () => client.open("session", "run", "step-1");
  const reload = async () => { slot("refresh").click(); await setImmediate(); };
  await open();
  return { slot, posts, verdict, open, reload, words, node };
}

for (const action of ["accept", "reject"]) test("Coding B6: clearing an earlier reason survives rereading and reopening before " + action, async () => {
  const { slot, open, reload, posts } = await report();
  const notes = slot("notes");
  assert.equal(notes.value, "Earlier reason");
  typeIn(notes, "");
  await reload();
  assert.equal(notes.value, "");
  slot("close").click();
  await open();
  assert.equal(notes.value, "");
  slot(action).click();
  await setImmediate();
  assert.deepEqual(posts, [{ action: action === "accept" ? "accepted" : "needs-work", notes: "", taskboard_id: "board", board_version: 4 }]);
});

test("Coding B6: an untouched field follows the saved reason, an unsent draft stays put", async () => {
  const { slot, reload, open, verdict, posts } = await report();
  verdict.notes = "The updated reason";
  await reload();
  const notes = slot("notes");
  assert.equal(notes.value, verdict.notes);
  typeIn(notes, "A newer thought");
  verdict.notes = "A later reply";
  await reload();
  assert.equal(notes.value, "A newer thought");
  slot("reject").click();
  await setImmediate();
  slot("close").click();
  verdict.notes = "Reviewed in another window";
  await open();
  assert.equal(notes.value, verdict.notes);
  assert.deepEqual(posts, [{ action: "needs-work", notes: "A newer thought", taskboard_id: "board", board_version: 4 }]);
});

for (const locale of ["zh", "en", "ja"]) test("Coding B7: an unknown outcome waits for reconciliation before acceptance — " + locale, async () => {
  const { slot, node, words, reload, posts } = await report(locale, true);
  const state = () => slot("detail").querySelectorAll("p").map(node => node.textContent);
  assert.ok(state().includes(words("coding.board.state.unknown-outcome")));
  assert.ok(!state().includes(words("coding.step.state.succeeded")));
  assert.ok(slot("accept").disabled);
  assert.ok(!slot("reject").disabled);
  slot("accept").click();
  assert.equal(posts.length, 0);
  node.unknown_outcome = false;
  await reload();
  assert.ok(state().includes(words("coding.step.state.succeeded")));
  assert.ok(!slot("accept").disabled);
  slot("accept").click();
  await setImmediate();
  assert.deepEqual(posts, [{ action: "accepted", notes: "Earlier reason", taskboard_id: "board", board_version: 4 }]);
});

const plans = codingModule("plans");

function planEditor(locale = "zh") {
  const { ctx, ports, q, words, messages, switchTo } = page(locale);
  ctx.molisWorkRequest = { show(node: MiniElement, _error: unknown, text: string) { node.textContent = text; } };
  const slot = (name: string) => q("[data-coding-plan" + (name ? "-" + name : "") + "]");
  const content = { title: "Plan A", steps: [
    { title: "Read", acceptance: "Listed", story_points: 4, estimate_source: "agent" },
    { title: "Draft", acceptance: "Ready" },
  ], blockers: "", change_reason: "" };
  const draft = { revision: 1, content, confirmed: null, source: { task: "Task", run_id: "run" } };
  let revision = draft.revision;
  const posts: { path: string; method: string; content: typeof content }[] = [];
  const reply = Promise.withResolvers<void>();
  const client = runInContext(plans, ctx).plansClient({ ...ports,
    api: async (path: string, method: string, body: { content: typeof content }) => {
      posts.push({ path, method, ...structuredClone(body) });
      const saved = { ...draft, revision: ++revision, content: body.content };
      if (posts.length === 1) await reply.promise;
      return { plan: saved };
    },
  });
  const load = (id: string, title: string, version = 1) => {
    switchTo(id);
    revision = version;
    client.update(id, { ...draft, content: { ...content, title }, revision }, [], revision);
  };
  const open = () => {
    slot("").querySelectorAll("button").find(button => button.textContent === words("coding.plan.view-adjust"))!.click();
    assert.ok(slot("dialog").open);
  };
  const input = (label: string, index = 0) => slot("fields").querySelectorAll("label")
    .filter(node => node.querySelector("span")?.textContent === words(label))[index]!.querySelector("input")!;
  const submit = () => slot("form").dispatchEvent({ type: "submit" });
  load("session", content.title);
  open();
  return { slot, words, messages, posts, reply, load, open, input, submit, client };
}

test("Coding B11: incomplete waits, estimates and reasons survive reopening and still have to be corrected to submit", async () => {
  const { slot, words, posts, reply, open, input, submit } = planEditor();
  const after = () => input("coding.plan.after-field", 1), points = () => input("coding.plan.points-field", 1);
  const reason = () => input("coding.plan.points-reason-field", 1);
  typeIn(after(), "1, x");
  typeIn(points(), "2x");
  typeIn(reason(), "  keep both  spaces  ");
  slot("close").click();
  open();
  assert.deepEqual([after().value, points().value, reason().value], ["1, x", "2x", "  keep both  spaces  "]);
  submit();
  assert.equal(slot("error").textContent, words("coding.server.plan-after", { step: 2 }));
  typeIn(after(), "1");
  submit();
  assert.equal(slot("error").textContent, words("coding.server.plan-story-points"));
  assert.equal(posts.length, 0);
  typeIn(points(), "3");
  submit();
  reply.resolve();
  await setImmediate();
  assert.deepEqual(posts, [{ path: "/sessions/session/plan", method: "POST", content: { title: "Plan A", steps: [
    { title: "Read", acceptance: "Listed", story_points: 4, estimate_source: "agent" },
    { title: "Draft", acceptance: "Ready", after: [1], story_points: 3, estimate_source: "human", estimate_reason: "keep both  spaces" },
  ], blockers: "", change_reason: "" } }]);
  assert.equal(slot("dialog").open, false);
});

test("Coding B11: keep the reason before the points and the checkbox apart from the unfinished waits until deliberately discarded", () => {
  const { slot, words, posts, load, open, input } = planEditor();
  typeIn(input("coding.plan.points-reason-field", 1), "Two paths");
  typeIn(input("coding.plan.after-field", 1), "1, ");
  const check = input("coding.plan.no-wait", 1);
  check.checked = true;
  check.dispatchEvent({ type: "change" });
  load("other", "Another session");
  open();
  assert.equal(input("coding.plan.points-reason-field", 1).value, "");
  slot("close").click();
  load("session", "Another revision", 2);
  open();
  assert.equal(input("coding.plan.after-field", 1).disabled, true);
  assert.equal(input("coding.plan.after-field", 1).value, "1, ");
  assert.equal(input("coding.plan.points-reason-field", 1).value, "Two paths");
  assert.equal(slot("error").textContent, words("coding.plan.newer"));
  slot("close").click();
  open();
  slot("fields").querySelectorAll("button").find(button => button.textContent === words("coding.plan.discard", { revision: 2 }))!.click();
  assert.equal(input("coding.plan.title-field").value, "Another revision");
  assert.equal(input("coding.plan.points-reason-field", 1).value, "");
  slot("close").click();
  load("session", "Fresh", 3);
  open();
  assert.equal(input("coding.plan.title-field").value, "Fresh");
  assert.equal(slot("error").textContent, "");
  assert.equal(posts.length, 0);
});

for (const [locale, later] of [["zh", "In progress"], ["en", "Plan A"], ["ja", "Submitted"]] as const) test("Coding B12: saving keeps later edits and waits for another submit, even after typing the same title — " + locale, async () => {
  const { slot, words, messages, posts, reply, open, input, submit } = planEditor(locale);
  const title = input("coding.plan.title-field");
  typeIn(title, "Submitted");
  submit();
  typeIn(title, "In progress");
  if (later !== "In progress") typeIn(title, later);
  submit();
  reply.resolve();
  await setImmediate();
  assert.equal(posts.length, 1);
  assert.equal(posts[0]!.content.title, "Submitted");
  assert.ok(slot("dialog").open);
  assert.equal(input("coding.plan.title-field"), title);
  assert.equal(slot("error").textContent, words("coding.plan.more-edits"));
  assert.deepEqual(messages, []);
  assert.equal(title.value, later);
  slot("close").click();
  open();
  assert.equal(input("coding.plan.title-field").value, later);
  assert.equal(slot("error").textContent, "");
  submit();
  await setImmediate();
  assert.deepEqual(posts.map(post => post.content.title), ["Submitted", later]);
  assert.deepEqual(messages, [words("coding.plan.saved")]);
  assert.equal(slot("dialog").open, false);
});

test("Coding B12: removing a step after submit survives cancellation and a late save", async () => {
  const { slot, words, messages, posts, reply, open, submit } = planEditor();
  submit();
  slot("fields").querySelectorAll("button").find(button => button.textContent === words("coding.plan.remove-step"))!.click();
  slot("dialog").dispatchEvent({ type: "cancel" });
  slot("dialog").close();
  reply.resolve();
  await setImmediate();
  assert.deepEqual(messages, []);
  assert.equal(slot("dialog").open, false);
  open();
  assert.equal(slot("fields").querySelectorAll("section").length, 1);
  assert.equal(posts.length, 1);
  assert.equal(posts[0]!.content.steps.length, 2);
  submit();
  await setImmediate();
  assert.deepEqual(posts[1]!.content.steps, [{ title: "Draft", acceptance: "Ready" }]);
});

test("Coding B12: a late receipt keeps the old session's unfinished value without touching the current editor", async () => {
  const { slot, messages, posts, reply, load, open, input, submit, client } = planEditor();
  typeIn(input("coding.plan.title-field"), "Submitted");
  submit();
  typeIn(input("coding.plan.points-field", 1), "2x");
  load("other", "Other");
  client.prepareStepRework("Other session's reason");
  typeIn(input("coding.plan.title-field"), "Other changes");
  reply.resolve();
  await setImmediate();
  assert.ok(slot("dialog").open);
  assert.equal(input("coding.plan.title-field").value, "Other changes");
  assert.deepEqual(messages, []);
  load("session", "Submitted", 2);
  open();
  assert.equal(input("coding.plan.points-field", 1).value, "2x");
  assert.equal(slot("error").textContent, "");
  load("other", "Other");
  open();
  assert.equal(input("coding.plan.title-field").value, "Other changes");
  assert.equal(slot("fields").querySelectorAll("textarea").at(-1)?.value, "Other session's reason");
  assert.deepEqual(posts.map(post => post.path), ["/sessions/session/plan"]);
});

for (const failed of [true, false]) test("Coding B12: reopening while waiting isolates the new editor from a late " + (failed ? "failure" : "success"), async () => {
  const { slot, messages, posts, reply, words, open, input, submit } = planEditor();
  typeIn(input("coding.plan.title-field"), "Submitted");
  submit();
  slot("close").click();
  open();
  const title = input("coding.plan.title-field");
  typeIn(title, "New edit");
  if (failed) reply.reject(new Error("offline"));
  else reply.resolve();
  await setImmediate();
  assert.equal(slot("error").textContent, "");
  assert.ok(slot("dialog").open);
  assert.equal(input("coding.plan.title-field"), title);
  assert.equal(slot("save").disabled, false);
  assert.deepEqual(messages, []);
  slot("close").click();
  open();
  assert.equal(input("coding.plan.title-field").value, "New edit");
  assert.notEqual(slot("error").textContent, words("coding.plan.newer"));
  assert.equal(posts.length, 1);
});

test("Coding B12: a save failure keeps what is still being edited and a successful retry cannot displace a newer version", async () => {
  const { slot, words, posts, reply, load, open, input, submit } = planEditor();
  typeIn(input("coding.plan.title-field"), "Submitted");
  submit();
  typeIn(input("coding.plan.title-field"), "Later");
  reply.reject(new Error("offline"));
  await setImmediate();
  assert.equal(slot("error").textContent, words("coding.error.request"));
  assert.equal(slot("save").disabled, false);
  assert.equal(slot("dialog").open, true);
  assert.equal(input("coding.plan.title-field").value, "Later");
  submit();
  load("session", "Revision four", 4);
  await setImmediate();
  assert.deepEqual(posts.map(post => post.content.title), ["Submitted", "Later"]);
  open();
  assert.equal(input("coding.plan.title-field").value, "Revision four");
});

test("Coding B12: compare a later local edit with the latest revision if an earlier save returns last", async () => {
  const { slot, words, messages, posts, reply, load, input, submit } = planEditor();
  typeIn(input("coding.plan.title-field"), "Submitted");
  submit();
  typeIn(input("coding.plan.title-field"), "Later");
  load("session", "Saved in another window", 3);
  reply.resolve();
  await setImmediate();
  assert.equal(input("coding.plan.title-field").value, "Later");
  const latest = slot("fields").querySelector("details");
  assert.equal(latest?.querySelector("h3")?.textContent, "Saved in another window");
  slot("fields").querySelectorAll("button").find(button => button.textContent === words("coding.plan.discard", { revision: 3 }))!.click();
  assert.equal(input("coding.plan.title-field").value, "Saved in another window");
  assert.deepEqual(messages, []);
  assert.equal(posts.length, 1);
});

test("Coding B12: discard during a save detaches the replacement editor and keeps the next unsaved draft", async () => {
  const { slot, words, messages, posts, reply, load, open, input, submit } = planEditor();
  typeIn(input("coding.plan.title-field"), "Local");
  slot("close").click();
  load("session", "Changed elsewhere", 2);
  open();
  submit();
  slot("fields").querySelectorAll("button").find(button => button.textContent === words("coding.plan.discard", { revision: 2 }))!.click();
  assert.equal(input("coding.plan.title-field").value, "Changed elsewhere");
  typeIn(input("coding.plan.title-field"), "New local");
  reply.resolve();
  await setImmediate();
  assert.equal(slot("dialog").open, true);
  slot("close").click();
  open();
  assert.equal(input("coding.plan.title-field").value, "New local");
  assert.deepEqual(messages, []);
  assert.deepEqual(posts.map(post => post.content.title), ["Local"]);
});
