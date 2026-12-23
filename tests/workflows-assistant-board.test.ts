import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import test, { type TestContext } from "node:test";
import type { AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantSendResult, AssistantStreamFrame, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { WORKFLOWS_PLUGIN_ID, workflowsActions as w } from "@molis-ai/molis-work-plugin-workflows";
import { connectorAssistantModel } from "./fixtures/connector-assistant-model.js";
import { deskAction, deskStep, openWorkflowsHome } from "./fixtures/workflows-home.js";

const NOTE = deskAction("note", []);

/** A conversation in which the Assistant starts a workflow of two things and a look; the second waits for `second`. `answer` is what the round says after that. */
async function started(t: TestContext, answer: () => string | Promise<string>) {
  const second = Promise.withResolvers<void>();
  const s = await openWorkflowsHome(t, { targets: [NOTE], handle: async (_id, input) => { if ((input as { title: string }).title === "第二件") await second.promise; return undefined; } });
  const two = deskStep(NOTE, "第二件"), flow = await s.save("两件事", [deskStep(NOTE, "第一件"), two, { step_id: "step-look1", type: "review", uses: [{ step: two.step_id, path: "note" }] }]);
  await connectorAssistantModel(t, s.home, (_body, turn) => turn === 1
    ? { name: "change-capability", input: { provider_id: WORKFLOWS_PLUGIN_ID, capability_id: w.start.capability_id, input: { id: flow.workflow_id } } } : answer(), s.withCatalog);
  const api = `/projects/${s.projectId}/api/assistant`, sent = await s.web.post<AssistantSendResult>(api + "/send", { text: "把两件事跑一遍", scope: s.projectId, request_id: "start-the-workflow-001" });
  const path = `${api}/works/${sent.work.work_id}`, stop = new AbortController();
  t.after(() => { second.resolve(); stop.abort(); });
  const stream = await fetch(s.origin + path + "/stream", { signal: stop.signal, headers: { origin: s.origin, accept: "text/event-stream" } });
  const lines = createInterface({ input: Readable.fromWeb(stream.body as ReadableStream<Uint8Array>) })[Symbol.asyncIterator]();
  let work: AssistantWorkView | undefined, board: readonly AgentBoardTask[] = [];
  const job = () => board.find(task => task.job), parts = () => { const id = job()?.id; return id ? board.filter(task => task.parent === id).map(task => task.state) : []; };
  /** Reads what the conversation's page is told until it says so. */
  const until = async (hit: (state: string | undefined, parts: readonly string[]) => unknown) => {
    while (!hit(work?.work.state, parts())) {
      const { value, done } = await lines.next();
      assert.ok(!done, "the conversation's stream ended early");
      if (!value.startsWith("data: ")) continue;
      const frame = JSON.parse(value.slice("data: ".length)) as AssistantStreamFrame;
      if (frame.type === "snapshot") work = frame.view;
      if (frame.type === "board" && frame.board.type === "view") board = frame.board.view.tasks;
    }
  };
  // Starting it is a change like any other the Assistant makes, so the person agrees in the conversation.
  await until(() => work?.reviews.length);
  const [review] = work!.reviews;
  await s.web.post(`${path}/reviews/${review!.review_id}`, { decision: "approve", version: review!.version });
  return { s, flow, path, second, until, job, parts };
}

test("decision 112: a workflow the Assistant starts stands on that conversation's board under its own name with each step, goes on after the round has ended, and waits there for the person", { timeout: 90_000 }, async t => {
  const { s, flow, second, until, job, parts } = await started(t, () => "开始了。");
  await until((state, now) => state === "completed" && now[1] === "running");
  assert.deepEqual([job()?.title, parts()], [flow.title, ["done", "running", "queued"]]);
  second.resolve();
  await until(() => job()?.state === "waiting");
  assert.deepEqual([job()?.title, parts()], [flow.title, ["done", "done", "waiting"]]);
  assert.deepEqual(s.reached.map(row => [row.title, row.audience]), [["第一件", "workflow"], ["第二件", "workflow"]]);
});

test("C-09 a round the person stops takes the workflow it started with it: nothing further is done", { timeout: 90_000 }, async t => {
  const talking = Promise.withResolvers<string>(), { s, flow, path, second, until } = await started(t, () => talking.promise);
  t.after(() => talking.resolve("开始了。"));
  await until((_state, now) => now[1] === "running");
  await s.web.post(path + "/control", { kind: "stop" });
  const { items: [run] } = await s.ok<{ items: { run_id: string }[] }>("GET", `/workflows/${flow.workflow_id}/runs`), { run: now } = await s.settled(run!.run_id);
  assert.notEqual(now.state, "done");
  second.resolve();
  await until(state => state !== "running");
  assert.deepEqual((await s.view(run!.run_id)).run.steps[2]!.state, "queued", "the step after it never began");
});
