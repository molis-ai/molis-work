import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import assert from "node:assert/strict";
import test from "node:test";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { openTestHome, serveTestHost, type TestHostServer } from "./fixtures/test-home.js";
import { connectorAssistantModel, takingUpSteps, toolField, untilSetup } from "./fixtures/connector-assistant-model.js";

const read = (server: TestHostServer, id: string) => server.web.get<AssistantWorkView>(`/api/assistant/works/${id}`);
const authorizationState = (server: TestHostServer, id: string) => server.web.get<{ status: string }>(`/api/settings/connectors/authorizations/${id}`);
const setup = { service_id: "model-api", method: "token", display_name: "Work service" };
// Each wait is preceded by a board-open: a round binds only its conversation's board, and a wait belongs to a step the round holds.
const openStep = [3, { name: "board-open", input: { id: "setup", title: "接入工作服务", onFailure: "block-for-human" } }] as const;
const query = (id: string) => ({ name: "read-capability", input: { capability_id: "connectors.authorization.read", provider_id: "system.connectors", input: { authorization_id: id } } });

for (const [restart, typing] of [[false, false], [false, true], ["restart", false], ["look while closing", false]] as const) test(`ASC-09 ASC-18 ASC-25 ASC-33: the Assistant resumes its own setup once without an open page${typing ? ", also when a draft was saved while its wait was looked at" : ""}${restart ? " after Host restart" : ""}${restart === "look while closing" ? ", also when its wait was looked at while the Host closed" : ""}`, { timeout: 70_000 }, async t => {
  let server: TestHostServer;
  let restartedHost: MolisWorkLocalHost | undefined;
  t.after(async () => { await server?.close(); await restartedHost?.close(); });
  const home = await openTestHome(t);
  server = home;
  let authorization = "";
  const model = await connectorAssistantModel(t, home.home, takingUpSteps((body, turn) => {
    if (turn === 1) return { name: "find-capabilities", input: { page_size: 1 } };
    if (turn === 2) return { name: "change-capability", input: { capability_id: "connectors.setup.prepare", provider_id: "system.connectors", input: setup } };
    if (turn === 3) {
      authorization = String(toolField(body.messages, "authorization_id") ?? "");
      return { name: "board-wait", input: { on: [{ kind: "external", checker: "molis.connector-setup", params: { authorization_id: authorization } }], onFailure: "block", deadlineMinutes: 30, reason: "等待工作服务接入" } };
    }
    if (turn === 4) return "正在等待你填写工作服务凭据。";
    if (turn === 5) return query(authorization);
    return "已读取到接入状态；连接已保存。";
  }, [openStep]), home.host.configurePersonalPlanning(home.home, withMolisWorkProjectCatalog));
  const sent = await home.web.post<AssistantSendResult>("/api/assistant/send", { text: "帮我接入工作服务，完成后读取接入状态", request_id: crypto.randomUUID() });
  const review = await untilSetup(async () => (await read(home, sent.work.work_id)).reviews[0], "setup approval");
  await home.web.post(`/api/assistant/works/${sent.work.work_id}/reviews/${review.review_id}`, { decision: "approve", version: review.version });
  const waiting = await untilSetup(async () => { const view = await read(home, sent.work.work_id); return view.work.state === "waiting-input" && view.rounds[0]?.phase === "completed" ? view : undefined; }, "durable setup wait");
  assert.equal(waiting.rounds.length, 1);
  assert.match(authorization, /^[0-9a-f-]{36}$/);
  assert.equal(model.requests.length, 5);
  const waitingCalls = model.allRequests.length;
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal((await read(home, sent.work.work_id)).work.state, "waiting-input");
  assert.equal(model.allRequests.length, waitingCalls, "pending owner checks never call a model, including the ending review");
  if (typing) {
    // The person types on in the conversation at the very moment the wait is looked at.
    const original = home.host.actionClient.bind(home.host), session = waiting.work.session_id!;
    let saved = false;
    const during = t.mock.method(home.host, "actionClient", (...args: Parameters<typeof original>) => {
      const client = original(...args);
      return { ...client, discoverOne: async (...asked: Parameters<typeof client.discoverOne>) => {
        const view = await client.discoverOne(...asked);
        if (!saved && asked[0].runtime_session_id === session && asked[1].capability_id === "connectors.authorization.read") {
          saved = true;
          await home.web.post(`/api/assistant/works/${sent.work.work_id}/draft`, { draft: "接好以后再说" });
        }
        return view;
      } };
    });
    const system = ensureSystemAgentService(home.host, home.home);
    const lastLook = async () => (await system.agentHost.adapter("prologue").collaboration!.read(PERSONAL_SPACE_PROJECT_ID, session))[0]?.wait?.conditions[0]?.last;
    // A draft alone changes nothing the look depends on (S-27): the look it was saved under answers as any other, and so does the next.
    const under = await untilSetup(async () => saved ? await lastLook() : undefined, "a look while a draft is saved");
    const next = await untilSetup(async () => { const look = await lastLook(); return look && look.at !== under.at ? look : undefined; }, "the look after a draft was saved");
    for (const look of [under, next]) assert.deepEqual([look.status, look.checker_error], ["pending", undefined], "a draft is neither a refusal nor a change the look has to sit out");
    during.mock.restore();
  }
  if (!restart) {
    // ASC-33: the borrowed transport can close while the Host keeps the pending work alive.
    await home.close();
    server = await serveTestHost(null, { home: home.home, host: home.host });
  }
  if (restart === "look while closing") {
    // The Host is no longer running and its Agent runtime still looks: what it finds then must not end the wait.
    const system = ensureSystemAgentService(home.host, home.home), closing = t.mock.method(home.host, "lifecycle", () => "closing" as const);
    const looked = await untilSetup(async () => (await system.agentHost.adapter("prologue").collaboration!.read(PERSONAL_SPACE_PROJECT_ID, waiting.work.session_id!))[0]?.wait?.conditions[0]?.last.checker_error, "a look while the Host closes");
    assert.equal(looked, "CHECKER_UNKNOWN", "a closing Host is not a refusal");
    closing.mock.restore();
  }
  if (restart) {
    await home.close(); await home.host.close();
    restartedHost = new MolisWorkLocalHost({ homeDirectory: home.home, completeText: null });
    server = await serveTestHost(null, { home: home.home, host: restartedHost });
  }
  const saved = await server.web.post<{ connection: { connection_id: string } }>("/api/settings/connectors/connections", { service_id: "model-api", token: "fixture-protected-setup-secret", display_name: "Work service", setup_id: authorization });
  const done = await untilSetup(async () => { const view = await read(server, sent.work.work_id); return view.rounds.length === 2 && view.work.state === "completed" ? view : undefined; }, "one automatic continuation");
  assert.equal(done.rounds.length, 2);
  const system = ensureSystemAgentService(restartedHost ?? home.host, home.home); await system.ready;
  const adapter = system.agentHost.adapter("prologue");
  const original = await adapter.read({ session_id: done.work.session_id!, run_id: done.rounds[0]!.run_id });
  const continued = await adapter.read({ session_id: done.work.session_id!, run_id: done.rounds[1]!.run_id });
  assert.equal(original.original_input?.written_by, "person");
  assert.deepEqual(continued.original_input, original.original_input, "automatic continuation reuses the canonical original, including across Host restart");
  assert.deepEqual(continued.frozen.continued_from, original.ref);
  assert.equal(model.requests.length, 7);
  assert.equal(toolField(model.requests[6]?.messages, "status"), "connected", "the resumed round reads the actual committed request");
  assert.equal(toolField(model.requests[6]?.messages, "connection_id"), saved.connection.connection_id);
  assert.doesNotMatch(JSON.stringify(model.allRequests), /fixture-protected-setup-secret|fixture-loopback-model/);
  assert.equal(withConnectorConnections(home.home, store => store.resolveToken(saved.connection.connection_id, "model-api")), "fixture-protected-setup-secret");
  await assert.rejects(server.web.post("/api/settings/connectors/connections", { service_id: "model-api", token: "fixture-replayed-secret", setup_id: authorization }), { status: 400 });
  const completedCalls = model.allRequests.length;
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal((await read(server, sent.work.work_id)).rounds.length, 2);
  assert.equal(model.requests.length, 7, "replayed completion cannot start another round");
  assert.equal(model.allRequests.length, completedCalls, "replayed completion does not call a model for any purpose");
});

test("ASC-33 ASC-34: the wait stands through a latest Send and a restart, and the continuation receives the latest request", { timeout: 70_000 }, async t => {
  let server: TestHostServer;
  let restartedHost: MolisWorkLocalHost | undefined;
  t.after(async () => { await server?.close(); await restartedHost?.close(); });
  const home = await openTestHome(t);
  server = home;
  let authorization = "";
  const latest = "继续接入，但接好后只读接入状态，不保存任何内容";
  const wait = () => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.connector-setup", params: { authorization_id: authorization } }], onFailure: "block", deadlineMinutes: 30, reason: "按最新要求等待接入" } });
  const model = await connectorAssistantModel(t, home.home, takingUpSteps((body, turn) => {
    if (turn === 1) return { name: "find-capabilities", input: { page_size: 1 } };
    if (turn === 2) return { name: "change-capability", input: { capability_id: "connectors.setup.prepare", provider_id: "system.connectors", input: setup } };
    if (turn === 3) { authorization = String(toolField(body.messages, "authorization_id") ?? ""); return wait(); }
    if (turn === 4) return "等待本人接入。";
    if (turn === 5) return query(authorization);
    if (turn === 6) return "继续等待；接好后只读状态。";
    if (turn === 7) return query(authorization);
    return "已只读核对接入状态。";
  }, [openStep]), home.host.configurePersonalPlanning(home.home, withMolisWorkProjectCatalog));
  const sent = await home.web.post<AssistantSendResult>("/api/assistant/send", { text: "接入工作服务后保存资料", request_id: crypto.randomUUID() });
  const approve = async (review: AssistantWorkView["reviews"][number]) => home.web.post(`/api/assistant/works/${sent.work.work_id}/reviews/${review.review_id}`, { decision: "approve", version: review.version });
  const initialReview = await untilSetup(async () => (await read(home, sent.work.work_id)).reviews[0], "initial setup approval");
  await approve(initialReview);
  await untilSetup(async () => { const view = await read(home, sent.work.work_id); return view.work.state === "waiting-input" && view.rounds[0]?.phase === "completed" ? view : undefined; }, "initial wait");
  await home.web.post("/api/assistant/send", { work_id: sent.work.work_id, text: latest, request_id: crypto.randomUUID() });
  await untilSetup(async () => { const view = await read(home, sent.work.work_id); return view.work.state === "waiting-input" && view.rounds.length === 2 && view.rounds[1]?.phase === "completed" ? view : undefined; }, "the same wait under latest intent");
  assert.equal((await authorizationState(home, authorization)).status, "prepared");
  assert.equal(model.requests.length, 7);
  await home.close(); await home.host.close();
  restartedHost = new MolisWorkLocalHost({ homeDirectory: home.home, completeText: null });
  server = await serveTestHost(null, { home: home.home, host: restartedHost });
  const saved = await server.web.post<{ connection: { connection_id: string } }>("/api/settings/connectors/connections", { service_id: "model-api", token: "fixture-latest-intent-secret", display_name: "Work service", setup_id: authorization });
  const done = await untilSetup(async () => { const view = await read(server, sent.work.work_id); return view.rounds.length === 3 && view.work.state === "completed" ? view : undefined; }, "latest-intent continuation");
  assert.equal(done.rounds.length, 3);
  assert.equal(model.requests.length, 9);
  assert.match(JSON.stringify(model.requests[7]?.messages), new RegExp(latest), "the resumed model consumes the latest accepted request from the same Session");
  assert.equal(toolField(model.requests[8]?.messages, "connection_id"), saved.connection.connection_id);
  assert.doesNotMatch(JSON.stringify(model.allRequests), /fixture-latest-intent-secret|fixture-loopback-model/);
  const completedCalls = model.allRequests.length;
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal((await read(server, sent.work.work_id)).rounds.length, 3);
  assert.equal(model.requests.length, 9, "one wait has it go on once");
  assert.equal(model.allRequests.length, completedCalls, "and calls no model for any purpose after that");
});
