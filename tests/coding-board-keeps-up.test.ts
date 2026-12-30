import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import test, { type TestContext } from "node:test";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentBoardTask, AgentReviewRequest, AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { at, board, conversation, look, type Step } from "./fixtures/ai-conversation.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { untilPasses } from "./fixtures/until-passes.js";

// Coding's board says what is so while its AI works and after it: the AI rearranges the steps it listed when the work turns out otherwise, and
// work it started that goes on by itself stands there until its owner says it is over, as on the Assistant's board.

type Conversation = Awaited<ReturnType<typeof conversation>>;
const soon = { timeout: 60_000 };

/** Coding's own page, open on the conversation of this round: the board it was last sent. */
async function page(t: TestContext, c: Conversation, { session_id }: AgentRunRef): Promise<() => readonly AgentBoardTask[]> {
  const { origin, controlToken } = c.f, headers = { origin, "content-type": "application/json", "x-molis-work-control-token": controlToken }, host = `${origin}/projects/${c.project}/api/host`;
  const opened = await fetch(`${host}/plugin-pages`, { method: "POST", headers: { ...headers, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify({ plugin_id: builtinPluginUuid("coding") }) });
  const { page_id } = await opened.json() as { page_id: string }, left = new AbortController();
  t.after(() => left.abort());
  const stream = await fetch(`${host}/plugin-board-stream?runtime=prologue&session=${session_id}`, { signal: left.signal, headers: { ...headers, accept: "text/event-stream", "x-molis-plugin-page": page_id } });
  assert.equal(stream.status, 200);
  let tasks: readonly AgentBoardTask[] = [];
  void (async () => {
    for await (const line of createInterface({ input: Readable.fromWeb(stream.body as ReadableStream<Uint8Array>) })) if (line.startsWith("data: ")) {
      const frame = JSON.parse(line.slice("data: ".length)) as { type: string; view?: { tasks: readonly AgentBoardTask[] } };
      if (frame.view) tasks = frame.view.tasks;
    }
  })().catch(() => undefined);
  return () => tasks;
}

test("a step that waited for one which failed is given another order by Coding's AI, and is done in the same round", { timeout: 120_000 }, async t => {
  const c = await conversation(t, "Coding", [look, said => ({ name: "board-plan", input: { ...board(said), nodes: [{ id: "patch", title: "Patch the parser", dependsOn: [] }, { id: "notes", title: "Write the notes", dependsOn: ["patch"] }] } }),
    () => ({ name: "board-open", input: { node: "patch" } }), at("patch", "failed"), look, said => ({ name: "board-revise", input: { ...board(said), node: "notes", change: "depends-on", dependsOn: [] } }),
    () => ({ name: "board-open", input: { node: "notes" } }), at("notes", "succeeded"), () => "The notes are written; the parser is still broken."]);
  const tasks = await page(t, c, (await c.say("Patch the parser and write the notes"))!);
  await untilPasses(() => assert.deepEqual(tasks().map(task => [task.title, task.state]), [["Patch the parser", "failed"], ["Write the notes", "done"]]), soon);
  assert.deepEqual(c.script, [], "nothing more was asked of it");
});

const press = (name: string, more: Partial<ActionDefinition["action"]>, id: object, output: object): ActionDefinition => ({ capability_id: `fixture.press.${name}`, operation: more.kind === "query" ? "query" : "command",
  action: { title: `Press ${name}`, description: "Print the booklet", kind: "operation", effect: "local_write", scope: "project", audiences: ["user", "agent"], permissions: [], subject_kinds: [],
    input_schema: { type: "object", properties: id as never }, output_schema: { type: "object", properties: output as never, required: ["id"] }, ...more } });
const TEXT = { type: "string" };
const START = press("start", { background_job: { id: "id", status: { capability_id: "fixture.press.read" }, input: "id", state: "state", done: ["done"], failed: ["failed"] } as never }, {}, { id: TEXT });
const READ = press("read", { kind: "query", effect: "read", job_report: { state: "state", title: "title", waiting: ["asking"], steps: "steps" } }, { id: TEXT }, { id: TEXT, state: TEXT, title: TEXT, steps: { type: "array", items: { type: "object" } } });

/** The Host's own provider, with a press whose print goes on after the call that started it. */
function serve(c: Conversation, now: { state: string; print: string }) {
  c.f.host.actionRegistry(molisWorkHostProjectReference({ databasePath: c.f.project.database_path, projectId: c.project })).registerProvider({ provider: { provider_id: "platform", title: "Press", kind: "system" }, definitions: [START, READ],
    handlers: [{ ...START, handle: async () => ({ id: "print-1" }) },
      { ...READ, handle: async () => ({ id: "print-1", state: now.state, title: "The booklet", steps: [{ id: "s1", title: "Set the type", state: "done" }, { id: "s2", title: "Print", state: now.print }] }) }] });
}
const print: Step = () => ({ name: "change-capability", input: { provider_id: "platform", capability_id: START.capability_id, input: {} } });

test("work Coding's AI started that goes on by itself stands on its board under its own name with its parts, holds no round, and ends as its owner ends it, after the Host was started again too", { timeout: 180_000 }, async t => {
  const c = await conversation(t, "Coding", [print, () => "The booklet is being printed."]), now = { state: "running", print: "running" };
  serve(c, now);
  const said = c.say("Print the booklet"), pending = "/api/agent/reviews?status=pending";
  const asked = await untilPasses(async () => { const { body } = await c.f.call<{ reviews: Array<{ request: AgentReviewRequest }> }>(c.project, pending); assert.ok(body.reviews[0]); return body.reviews[0].request; }, soon);
  assert.equal((await c.f.call(c.project, "/api/agent/reviews/decide", { review_id: asked.review_id, version: asked.reference.version, decision: "approve" })).status, 200);
  const run = (await said)!;
  let tasks = await page(t, c, run);
  const shown = () => tasks().map(task => [task.title, task.state, task.holder?.kind]);
  const running = [["The booklet", "running", "job"], ["Set the type", "done", "job"], ["Print", "running", "job"]];
  await untilPasses(() => assert.deepEqual(shown(), running), soon);
  assert.equal(c.requests.length, 2, "the round ended with its answer: the AI is not sent back to a step that is not its own");
  await c.f.restart();
  serve(c, now);
  tasks = await page(t, c, run);
  await untilPasses(() => assert.deepEqual(shown(), running), soon);
  Object.assign(now, { state: "done", print: "done" });
  await untilPasses(() => assert.deepEqual(shown(), running.map(([title, , holder]) => [title, "done", holder])), { timeout: 90_000 });
  assert.equal(c.requests.length, 2, "nothing goes on from it by itself");
});
