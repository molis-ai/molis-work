// 115-2A 2A-3: the person changes the Assistant's own board from its page, by the same way as Coding's, and the round running there hears of it.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { assistantServiceFor, ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import type { AgentBoardChange, AgentBoardChangeResult, AgentBoardStepWork } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { openTestHome, testProjectReference } from "./fixtures/test-home.js";
import { connectorAssistantModel, untilSetup } from "./fixtures/connector-assistant-model.js";

test("a step the Assistant listed is reworded and taken on by the person while it works, it is told before its next reply, and one it finished is changed no more", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t), system = ensureSystemAgentService(home.host, home.home); await system.ready;
  const works = "/api/assistant/works/";
  const change = (work: string, body: AgentBoardChange) => home.web.post<AgentBoardChangeResult>(`${works}${work}/steps`, { change: body });
  let session = "", work = "", told = "", mine = "";
  const board = async () => (await system.agentHost.adapter("prologue").conversationBoard!.read({ session_id: session, runtime_id: "prologue" })).tasks;
  const report = (body: Record<string, unknown>, node: string, state: string, note: string) => {
    const text = JSON.stringify(body.messages);
    return { name: "board-report", input: { board: /Conversation board: ([\w-]+)/u.exec(text)![1], version: Number([...text.matchAll(/at version (\d+)/gu)].at(-1)![1]), node, state, note } };
  };
  const model = await connectorAssistantModel(t, home.home, async (body, turn) => {
    if (turn === 1) return { name: "board-plan", input: { board: /Conversation board: ([\w-]+)/u.exec(JSON.stringify(body.messages))![1], nodes: [{ id: "read", title: "读一遍说明" }, { id: "send", title: "发出去", dependsOn: ["read"] }] } };
    if (turn === 2) return report(body, "read", "running", "开始读");
    if (turn === 3) return report(body, "read", "succeeded", "读完了");
    if (turn === 4) {
      work = (await untilSetup(async () => (await home.web.get<{ items: { work_id: string }[] }>("/api/assistant/works")).items[0], "the work")).work_id;
      session = (await home.web.get<AssistantWorkView>(works + work)).work.session_id!;
      const reworded = await change(work, { kind: "rename", node: "send", title: "  先发给\n小林看 " });
      assert.equal(reworded.told, true, "a round is running");
      mine = reworded.node;
      assert.deepEqual(await change(work, { kind: "assign", node: mine, to: "me" }), { node: mine, told: true });
      return { name: "board-read", input: { board: /Conversation board: ([\w-]+)/u.exec(JSON.stringify(body.messages))![1] } };
    }
    if (!told) told = JSON.stringify(body.messages);
    return "说明读完了，发给小林这一步是你来。";
  }, home.host.configurePersonalPlanning(home.home, withMolisWorkProjectCatalog));
  const sent = await home.web.post<AssistantSendResult>("/api/assistant/send", { text: "把说明发给小林", request_id: randomUUID() });
  await untilSetup(async () => (await home.web.get<AssistantWorkView>(works + sent.work.work_id)).work.state === "completed" || undefined, "the reply");
  assert.equal(model.requests.length, 5, "a step of the person's own does not hold the round");
  // However deep the material is wrapped: both changes, with the words as the person wrote them.
  const plain = told.replaceAll("\\", "");
  assert.match(plain, /"change":\{"kind":"rename","node":"send","title":"  先发给n小林看 "\}/);
  assert.match(plain, /"change":\{"kind":"assign","node":"user-[\da-f-]+","to":"me"\}/);
  assert.deepEqual((await board()).map(task => [task.id, task.title, task.title_from, task.state, task.changeable ?? false]), [["read", "读一遍说明", "ai", "done", false], [mine, "先发给\n小林看", "person", "waiting", true]]);

  // One change is several writes. Once the person's authority is gone (the request cancelled, the page's grant or the account withdrawn), none follows.
  const { service } = assistantServiceFor({ localHost: home.host, homeDirectory: home.home, projectReference: testProjectReference(home.host, home.home), agentHost: system.agentHost, agentReady: () => system.ready, projectTitle: async () => null });
  const before = await board();
  let checked = 0;
  const withdrawn = () => { throw Object.assign(new Error("withdrawn"), { code: "actions.forbidden" }); };
  await assert.rejects(service.changeStep(work, { kind: "rename", node: mine, title: "发给小王看" }, { beforeEffect: async () => { if (checked++) withdrawn(); }, assertCurrent: () => { if (checked > 1) withdrawn(); } }), { code: "actions.forbidden" });
  assert.ok(checked > 1, "the authority was looked at again, right before a write");
  assert.deepEqual(await board(), before);

  // Over, so nothing is told; the step can still be handled, and one that ended cannot be reworded.
  assert.deepEqual(await change(work, { kind: "resolve", node: mine, state: "succeeded" }), { node: mine, told: false });
  await assert.rejects(change(work, { kind: "rename", node: "read", title: "再读一遍" }), { code: "agent.board_step_started" });
  assert.deepEqual(await home.web.get<AgentBoardStepWork>(`${works}${work}/steps/read`), { generation: 1, ended: "succeeded", said: "读完了", files: [], commands: [] });
  // The door is the panel's own: what is not a change is refused there, and a work that is not there has no board.
  await assert.rejects(change(work, { kind: "finish", node: "read" } as never), { code: "actions.input_invalid" });
  await assert.rejects(change(randomUUID(), { kind: "add", title: "再加一步" }), { code: "assistant.not_found" });
});
