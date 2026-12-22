import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { ActionError, bindActionClient, presentActionResult, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { GOALS_PLUGIN_ID, goalsActions } from "@molis-ai/molis-work-plugin-goals";
import type { GoalSplitInput } from "@molis-ai/molis-work-plugin-goals/contract";
import { currentPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { openTestHome } from "./fixtures/test-home.js";

async function splitFixture(t: TestContext, answer: () => string | Response) {
  const env = await openTestHome(t, { host: { completeText: undefined } });
  const model = await recordingTextModel(t, env.home, answer, env.withCatalog);
  const project = await env.createProject("Split steps", [GOALS_PLUGIN_ID]);
  const client = env.host.actionClient(project.reference);
  const caller: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", locale: "en",
    principal: { kind: "human", entry: "workbench" }, permissions: ["goals:read", "goals:write", "attention:write", "model:invoke"] };
  const input: GoalSplitInput = { summary: "Pilot", idempotency_key: "pilot", fragment: {
    object: { kind: "field_note", id: "report", title: "Pilot" }, granularity: "block",
    targets: [{ kind: "block", role: "task", text: "Prepare the draft and invite readers." }],
  } };
  const actions = (control?: Partial<ActionCallContext>) => bindActionClient(client, () => ({ ...caller, ...control }));
  return { home: env.home, requests: model.requests,
    split: (control?: Partial<ActionCallContext>) => actions(control).invoke(goalsActions.fragmentSplit, input),
    proposals: async () => (await actions().invoke(goalsActions.treeRead, {})).proposals };
}

for (const failure of ["actions.configuration_changed", "actions.forbidden"]) {
  const title = failure === "actions.forbidden"
    ? "the caller that asked loses write access at commit; the waiter saves the same paid answer, nothing is asked again"
    : "the model binding changed at commit; the answer no longer stands, so both callers stop and nothing is asked again";
  test(`goals.fragment.split: ${title}`, async t => {
    const f = await splitFixture(t, () => JSON.stringify({ steps: [{ title: "Prepare the draft" }] }));
    let changed = false;
    const validate_authority = async () => {
      // Transaction preparation marks the action checked. Earlier model dispatch and delivery checks leave it unset.
      if (changed || !f.requests.length || !currentPluginAction()?.checked?.passed) return;
      changed = true;
      if (failure === "actions.forbidden") throw new ActionError("actions.forbidden", "The submitting caller lost write access", { text_key: "" });
      withConnectorConnections(f.home, store => {
        const connection = store.list("model-api")[0]!;
        store.setEnabled(connection.connection_id, false);
        store.setEnabled(connection.connection_id, true);
      });
    };
    const outcomes = await Promise.allSettled([f.split({ validate_authority }), f.split({ validate_authority })]);
    assert.ok(changed);
    assert.equal(f.requests.length, 1);
    const ends = outcomes.map(result => result.status === "rejected" ? result.reason.code : "submitted").sort();
    if (failure === "actions.forbidden") {
      assert.deepEqual(ends, [failure, "submitted"]);
      assert.equal((await f.proposals()).length, 1);
    } else {
      assert.deepEqual(ends, [failure, failure]);
      assert.equal((await f.proposals()).length, 0, "an answer whose model binding changed is not saved by anyone");
    }
  });
}

test("goals.fragment.split: cancelled after the answer came back, the person's retry of the same request saves that answer without asking again", async t => {
  const f = await splitFixture(t, () => JSON.stringify({ steps: [{ title: "Invite readers" }] }));
  const first = new AbortController();
  const validate_authority = async () => {
    // The answer is in and the save is being prepared: the person cancels now.
    if (f.requests.length && currentPluginAction()?.checked?.passed && !first.signal.aborted) first.abort();
    first.signal.throwIfAborted();
  };
  await assert.rejects(f.split({ signal: first.signal, validate_authority }), error =>
    error instanceof Error && (error.name === "AbortError" || error instanceof ActionError && error.code === "actions.cancelled"));
  assert.equal((await f.proposals()).length, 0);
  const retried = await f.split();
  assert.ok("proposal" in retried);
  assert.equal(f.requests.length, 1, "the paid answer is saved, not bought again");
  assert.deepEqual((await f.proposals()).map(row => row.proposal_id), [retried.proposal.proposal_id]);
});

test("goals.fragment.split: a slow waiter replays the other waiter's submission after the first call is cancelled", { timeout: 30_000 }, async t => {
  const first = new AbortController();
  const f = await splitFixture(t, () => {
    if (!first.signal.aborted) first.abort();
    return JSON.stringify({ steps: [{ title: "Invite readers" }] });
  });
  const cancelled = assert.rejects(f.split({ signal: first.signal }), error =>
    error instanceof Error && (error.name === "AbortError" || error instanceof ActionError && error.code === "actions.cancelled"));
  const next = f.split();
  const slow = f.split({ validate_authority: async () => { if (first.signal.aborted) await next; } });
  const [, submitted, replay] = await Promise.all([cancelled, next, slow]);
  assert.equal(f.requests.length, 2, "only the interrupted request and one replacement");
  assert.ok("proposal" in submitted && "proposal" in replay);
  assert.equal(submitted.replayed, false);
  assert.equal(replay.replayed, true);
  assert.equal(replay.proposal.proposal_id, submitted.proposal.proposal_id);
  assert.deepEqual((await f.proposals()).map(row => row.proposal_id), [submitted.proposal.proposal_id]);
});

test("goals.fragment.split replays a truncated answer verbatim with both flags and no proposal", async t => {
  const text = '{"steps":[{"title":"Prepare the draft';
  const f = await splitFixture(t, () => {
    const events = [
      { type: "message_start", message: { id: "split", type: "message", role: "assistant", model: "fixture-model", content: [], usage: { input_tokens: 20, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 10 } },
      { type: "message_stop" },
    ];
    return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
      { headers: { "content-type": "text/event-stream" } });
  });
  const [first, second] = await Promise.all([f.split(), f.split()]);
  const replay = await f.split();
  assert.equal(f.requests.length, 1);
  assert.deepEqual(await f.proposals(), []);
  for (const answer of [first, second, replay]) assert.deepEqual(answer, { text, json_invalid: true, truncated: true });
  assert.equal(presentActionResult(goalsActions.fragmentSplit.action.result_view, replay)?.truncated, true, "the card that ran it says the answer was cut short");
});
