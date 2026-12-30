// S-stopped-work-reopen (the owner, 2026-12-24): a work of the Assistant's that the person stopped goes on by their own act in it alone, their press of
// 「接着做」 on its board or words they typed and sent. So does one they brought back from the
// archive. The lifetime's own refusals are tests/security-invariants-work-lifetimes.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { assistantServiceFor, ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantSendInput, AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { openTestHome, testProjectReference } from "./fixtures/test-home.js";
import { connectorAssistantModel, untilSetup } from "./fixtures/connector-assistant-model.js";
import { assistantLifetime } from "./fixtures/work-lifetimes.js";

const works = "/api/assistant/works/", refused = { code: "agent.work_ended" };

/** A Home whose Assistant lists two steps, begins the first and is still at it when the person stops the work. */
async function stoppedWork(t: TestContext) {
  const home = await openTestHome(t), system = ensureSystemAgentService(home.host, home.home); await system.ready;
  let hold = true;
  const asked: string[] = [], model = await connectorAssistantModel(t, home.home, async (body, turn) => {
    const said = JSON.stringify(body.messages), board = /Conversation board: ([\w-]+)/u.exec(said)![1];
    if (turn === 1) return { name: "board-plan", input: { board, nodes: [{ id: "round", title: "改按钮圆角" }, { id: "readme", title: "更新说明", dependsOn: ["round"] }] } };
    if (turn === 2) return { name: "board-report", input: { board, version: Number([...said.matchAll(/at version (\d+)/gu)].at(-1)![1]), node: "round", state: "running", note: "开始" } };
    if (hold) return new Promise<string>(resolve => t.signal.addEventListener("abort", () => resolve(""), { once: true }));
    asked.push(said);
    return "好，接着做。";
  }, home.host.configurePersonalPlanning(home.home, withMolisWorkProjectCatalog));
  const { work: { work_id } } = await home.web.post<AssistantSendResult>("/api/assistant/send", { text: "把按钮改圆一点，再更新说明", request_id: randomUUID() });
  const read = () => home.web.get<AssistantWorkView>(works + work_id);
  await untilSetup(async () => model.requests.length === 3 || undefined, "the step under way");
  const stop = async () => { await home.web.post(works + work_id + "/control", { kind: "stop" }); return untilSetup(async () => { const view = await read(); return view.work.state === "stopped" ? view : undefined; }, "the stop"); };
  const { service, store } = assistantServiceFor({ localHost: home.host, homeDirectory: home.home, projectReference: testProjectReference(home.host, home.home), agentHost: system.agentHost, agentReady: () => system.ready, projectTitle: async () => null });
  const post = (body: object) => home.web.post<AssistantSendResult>("/api/assistant/send", { work_id, request_id: randomUUID(), text: "接着做", ...body });
  const settled = (rounds: number) => untilSetup(async () => { const view = await read(); return view.rounds.length === rounds && !["running", "queued"].includes(view.work.state) ? view : undefined; }, `${rounds} rounds`);
  const lifetime = async () => (await assistantLifetime(system.agentHost, store.get(LOCAL_PERSON_ACTOR_ID, work_id)))!;
  return { home, system, work_id, service, read, stop, post, settled, lifetime, asked, release: () => { hold = false; } };
}

test("S-stopped-work-reopen the person's press of 「接着做」 on the board goes on with a work they stopped, in a new round and in the folder it had", { timeout: 120_000 }, async t => {
  const w = await stoppedWork(t), before = await w.lifetime(), stopped = await w.stop(), [first] = stopped.rounds;
  assert.equal((await w.lifetime()).lifecycle, "ended");
  w.release();
  const go = { written_by: "page", goes_on_run: first!.run_id };
  // The board's press alone: other words a page writes for the person are no act of theirs in this work.
  await assert.rejects(w.post(go), refused);
  // Nor can a page make such a press of something else, or claim whose act it was.
  for (const wrong of [{ board_go_on: true }, { ...go, board_go_on: "yes" }, { ...go, board_go_on: true, work_id: undefined }]) await assert.rejects(w.post(wrong), { code: "assistant.invalid" });
  await assert.rejects(w.post({ ...go, own_act: true }), refused);
  assert.equal((await w.read()).rounds.length, 1);
  assert.equal((await w.post({ ...go, board_go_on: true })).outcome, "started");
  const after = await w.settled(2);
  assert.deepEqual(after.rounds.map(({ phase, folder }) => [phase, folder?.workspace_id]), [["stopped", first!.folder?.workspace_id], ["completed", first!.folder?.workspace_id]], "what was stopped stays stopped");
  const open = await w.lifetime();
  assert.equal(open.lifecycle, "open");
  assert.notEqual(open.epoch, before.epoch);
  assert.equal(w.asked.length, 1);
});

test("S-stopped-work-reopen words the person types and sends go on with it; the Host, a schedule and whoever cannot prove the person's own act do not", { timeout: 120_000 }, async t => {
  const w = await stoppedWork(t);
  await w.stop();
  w.release();
  const send = (more: Partial<AssistantSendInput> = {}) => ({ work_id: w.work_id, text: "到时间了，接着做", request_id: randomUUID(), ...more });
  await assert.rejects(w.service.send(send(), { schedule_label: "每天" }, "host"), refused, "a timed message");
  await assert.rejects(w.service.send(send(), {}, "assistant"), refused, "a part's or an Agent's words");
  await assert.rejects(w.service.send(send(), {}), refused, "a caller without the person's own act");
  await assert.rejects(w.service.send(send({ written_by: "page", board_go_on: true }), {}), refused, "the mark of a press without the press");
  assert.equal((await w.lifetime()).lifecycle, "ended");
  assert.equal((await w.post({ text: "接着把剩下的做完" })).outcome, "started");
  await w.settled(2);
  assert.match(w.asked[0]!, /接着把剩下的做完/u);
  // Open again, it is a work like any other: the timed message is taken.
  assert.equal((await w.service.send(send(), { schedule_label: "每天" }, "host")).outcome, "started");
  await w.settled(3);
});

test("S-stopped-work-reopen a work whose next round does not start is as stopped as it was, and still theirs to go on with", { timeout: 120_000 }, async t => {
  const w = await stoppedWork(t);
  await w.stop();
  w.release();
  const start = t.mock.method(w.system.agentHost, "start", async () => { throw Object.assign(new Error("No model answers now"), { code: "models.unavailable" }); });
  await assert.rejects(w.service.send({ work_id: w.work_id, text: "接着把剩下的做完", request_id: randomUUID() }, { own_act: true }), (error: { code?: string; details?: { work?: { draft?: string } } }) => {
    assert.deepEqual([error.code, error.details?.work?.draft], ["models.unavailable", "接着把剩下的做完"]);
    return true;
  });
  assert.equal(start.mock.callCount(), 1, "it was refused where the round would begin");
  start.mock.restore();
  assert.deepEqual([(await w.lifetime()).lifecycle, (await w.read()).rounds.length, (await w.read()).work.draft], ["ended", 1, "接着把剩下的做完"], "their words are kept");
  await assert.rejects(w.service.send({ work_id: w.work_id, text: "到时间了，接着做", request_id: randomUUID() }, { schedule_label: "每天" }, "host"), refused, "a timed message");
  // Said twice at once: one that does not get to start takes nothing from the other.
  const said = await Promise.allSettled(["接着把剩下的做完", "再加一行说明"].map(text => w.post({ text })));
  assert.ok(said.some(({ status }) => status === "fulfilled"), JSON.stringify(said));
  await untilSetup(async () => { const { rounds, work } = await w.read(); return rounds.length > 1 && !["running", "queued"].includes(work.state) || undefined; }, "their round");
  assert.equal((await w.read()).rounds[1]!.phase, "completed");
  assert.equal((await w.lifetime()).lifecycle, "open");
});

test("S-stopped-work-reopen a work brought back from the archive goes on by their own act, and by nobody else's", { timeout: 120_000 }, async t => {
  const w = await stoppedWork(t);
  await w.stop();
  w.release();
  await w.home.web.post(works + w.work_id + "/archive", { archived: true });
  await assert.rejects(w.post({ text: "接着做" }), refused);
  assert.equal((await w.lifetime()).ended_reason, "archived");
  await w.home.web.post(works + w.work_id + "/archive", { archived: false });
  await assert.rejects(w.service.send({ work_id: w.work_id, text: "到时间了，接着做", request_id: randomUUID() }, { schedule_label: "每天" }, "host"), refused, "a timed message");
  assert.equal((await w.lifetime()).lifecycle, "ended", "bringing it back begins nothing");
  assert.equal((await w.post({ text: "接着做" })).outcome, "started");
  await w.settled(2);
  assert.equal((await w.lifetime()).lifecycle, "open");
});
