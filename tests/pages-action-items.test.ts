import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID, pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { recordingTextModel, type ModelWire } from "./fixtures/recording-text-model.js";
import { openTestHome } from "./fixtures/test-home.js";

// 104-1b: the writing assistant's action items are the model's structured list (decision 90, the person's 12-15 choice), and an answer
// cut short at the model's output limit comes back marked, whatever the command.
async function writingFixture(t: TestContext, answer: (request: ModelWire) => string | Response) {
  const env = await openTestHome(t, { host: { completeText: undefined } });
  const model = await recordingTextModel(t, env.home, answer, env.withCatalog);
  const project = await env.createProject("Action items", [PAGES_PLUGIN_ID]);
  const caller: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", locale: "en",
    principal: { kind: "human", entry: "workbench" }, permissions: PAGES_ACTION_PERMISSIONS };
  const bound = bindActionClient(env.host.actionClient(project.reference), () => caller);
  const { document } = await bound.invoke(pagesActions.create, { title: "Plan", markdown: "Draft the brief, then invite the readers." });
  const ask = (command: NonNullable<(typeof pagesActions.ai)["__types__"]>["input"]["command"]) => bound.invoke(pagesActions.ai, { id: document.id, command, text: "Draft the brief, then invite the readers." });
  return { requests: model.requests, ask };
}

const cut = (text: string) => {
  const events = [
    { type: "message_start", message: { id: "cut", type: "message", role: "assistant", model: "fixture-model", content: [], usage: { input_tokens: 20, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 10 } },
    { type: "message_stop" },
  ];
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
};

test("Pages action items come back as the model's list, each item as written, and only actions asks for a structure", async t => {
  const items = ["Draft the brief", "  1. Invite the readers by Friday  "];
  const f = await writingFixture(t, request => JSON.stringify(request.tools ? { items } : "plain"));
  const result = await f.ask("actions");
  assert.deepEqual(result.items, items, "nothing is split, renumbered or trimmed out of the model's items");
  assert.equal(result.json_invalid, undefined);
  assert.ok(f.requests[0]!.tools, "the list is asked for as a structure");
  await f.ask("summarize");
  assert.equal(f.requests[1]!.tools, undefined, "other commands stay plain text");
});

test("Pages keeps an action-items answer that is not a list whole, marked, with no items to turn into tasks", async t => {
  const prose = "Sure:\n- Draft the brief\n- Invite the readers";
  const f = await writingFixture(t, () => prose);
  const result = await f.ask("actions");
  assert.deepEqual([result.text, result.json_invalid, result.items, result.truncated], [prose, true, undefined, undefined]);
  assert.equal(f.requests.length, 1);
});

test("Pages marks a writing answer cut short at the output limit and keeps what came back", async t => {
  const f = await writingFixture(t, request => cut(request.tools ? '{"items":["Draft the brief","Invi' : "The brief first, then the rea"));
  const summary = await f.ask("summarize");
  assert.deepEqual([summary.text, summary.truncated], ["The brief first, then the rea", true]);
  const listed = await f.ask("actions");
  assert.deepEqual([listed.text, listed.json_invalid, listed.truncated, listed.items], ['{"items":["Draft the brief","Invi', true, true, undefined]);
  assert.equal(f.requests.length, 2);
});
