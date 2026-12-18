import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough, Readable } from "node:stream";
import test, { type TestContext } from "node:test";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { AssistantService, ensureSystemAgentService, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantSendResult, type AssistantStreamFrame } from "@molis-ai/molis-work-contracts/services/assistant";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { openTestHome, serveTestHost } from "./fixtures/test-home.js";

async function setup(t: TestContext, materials?: unknown[]) {
  const home = await mkdtemp(join(tmpdir(), "assistant-stream-"));
  const text = new PassThrough({ objectMode: true });
  const model = await recordingTextModel(t, home, () => text);
  let visible = true;
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, overviewProjectAccess: () => visible });
  let active = true;
  const server = await serveTestHost(null, { home, host, assertAccountCurrent() {
    if (!active) throw new Error("The original account is no longer open.");
  } });
  const signal = AbortSignal.timeout(30_000);
  const stop = new AbortController();
  t.after(async () => {
    stop.abort(); text.end();
    await server.close(); await host.close(); await rm(home, { recursive: true, force: true });
  });
  const requestId = randomUUID();
  const send = await fetch(server.origin + "/api/assistant/send", { method: "POST", signal,
    headers: { origin: server.origin, "content-type": "application/json", "x-molis-work-control-token": server.controlToken, "x-molis-work-idempotency-key": randomUUID() },
    body: JSON.stringify({ text: "说明本周上线情况", materials, scope: PERSONAL_SPACE_PROJECT_ID, request_id: requestId }) });
  const result = await send.json() as AssistantSendResult;
  assert.ok(send.ok && result.work?.session_id, JSON.stringify(result));
  const path = "/api/assistant/works/" + result.work.work_id + "/stream";
  const subscribe = (headers = {}, prefix = "") => fetch(server.origin + prefix + path, {
    signal: AbortSignal.any([signal, stop.signal]), headers: { origin: server.origin, accept: "text/event-stream", ...headers },
  });
  return { subscribe, host, server, text, result, model, requestId, loseProject: () => { visible = false; }, changeAccount: () => { active = false; } };
}

async function frames(response: Response) {
  if (!response.ok) assert.fail(await response.text());
  assert.equal(response.headers.get("content-type")?.split(";")[0], "text/event-stream");
  assert.ok(response.body);
  const seen: AssistantStreamFrame[] = [];
  const lines = createInterface({ input: Readable.fromWeb(response.body) });
  const output = new ReadableStream<AssistantStreamFrame>({ async start(queue) {
    for await (const line of lines) {
      if (!line || line.startsWith(":")) continue;
      assert.ok(line.startsWith("data: "), "the host emits one JSON data line per event");
      const frame = JSON.parse(line.slice("data: ".length)) as AssistantStreamFrame;
      assert.equal(frame.sequence, seen.length + 1);
      seen.push(frame); queue.enqueue(frame);
    }
    queue.close();
  } }).getReader();
  return { seen, output, async until(hit: (frame: AssistantStreamFrame) => boolean) {
    for (;;) {
      const { done, value } = await output.read().catch(cause => {
        throw new Error("Stream failed after " + seen.map(frame => frame.type).join(", "), { cause });
      });
      assert.ok(!done, "unexpected end after " + seen.map(frame => frame.type).join(","));
      if (hit(value)) return value;
    }
  } };
}

test("S-assistant-stream: plugin and foreign project pages get no Assistant events", { timeout: 60_000 }, async t => {
  const { subscribe, server, text } = await setup(t);
  for (const key of ["x-molis-plugin-page", "x-molis-context-page"]) {
    const response = await subscribe({ [key]: "unbound" });
    assert.equal(response.status, 403);
    assert.ok(!response.headers.get("content-type")?.includes("text/event-stream"));
  }
  const other = await server.createProject("Separate");
  const response = await subscribe({}, "/projects/" + other.project_id);
  assert.equal(response.status, 403);
  assert.ok(!response.headers.get("content-type")?.includes("text/event-stream"));
  text.end("ok");
});

test("S-assistant-stream: a work reference cannot subscribe to a different installation's session", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Same partition");
  const agents = ensureSystemAgentService(home.host, home.home);
  await agents.ready;
  const adapter = agents.agentHost.adapter("prologue"), store = home.host.assistantStore!();
  for (const owner of [
    { plugin_id: randomUUID(), install_id: ASSISTANT_INSTALL_ID },
    { plugin_id: ASSISTANT_PLUGIN_ID, install_id: randomUUID() },
  ]) {
    const session = await adapter.createSession({ ...owner, project_id: project.project_id, actor_id: LOCAL_PERSON_ACTOR_ID,
      title: "Other session", role_id: "assistant" });
    // Reproduce a mismatched binding even though the work itself belongs to the current person and project.
    const work = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "Own work", scope: project.project_id, project_ref: project.reference, origin: null });
    store.update(LOCAL_PERSON_ACTOR_ID, work.work_id, null, { session_id: session.session_id });
    const response = await fetch(`${home.origin}/projects/${project.project_id}/api/assistant/works/${work.work_id}/stream`,
      { headers: { origin: home.origin, accept: "text/event-stream" }, signal: t.signal });
    assert.equal(response.status, 403);
    assert.ok(!response.headers.get("content-type")?.includes("text/event-stream"));
    assert.ok(!(await response.text()).includes(session.session_id));
  }
});

test("S-assistant-stream: reopening a work and reading or acting on its tasks keep the original page authority", { timeout: 60_000 }, async t => {
  const { server, text, result, model, requestId } = await setup(t);
  const other = await server.createProject("Other work");
  const target = "/api/assistant/works/" + result.work.work_id;
  const wrong = "/projects/" + other.project_id;
  const attempt = target + "/sdk-subtasks/" + result.run_id + "/unknown";
  const read = (path: string, prefix: string, headers = {}) => fetch(server.origin + prefix + path, { headers: { origin: server.origin, ...headers } });
  assert.equal((await read(target + "/sdk-subtasks", "")).status, 200);
  for (const path of [target, "/api/assistant/characters?work=" + result.work.work_id, "/api/assistant/requests/" + requestId, target + "/rounds", target + "/objects", target + "/sdk-subtasks", attempt, target + "/subtask"]) {
    for (const response of [await read(path, wrong), await read(path, "", { "x-molis-context-page": "unbound" })]) {
      assert.equal(response.status, 403, path);
      assert.ok(!(await response.text()).includes("说明本周上线情况"), path);
    }
  }
  const act = async (path: string, body: object) => {
    const response = await fetch(server.origin + wrong + path, {
      method: "POST", headers: { origin: server.origin, "content-type": "application/json", "x-molis-work-control-token": server.controlToken,
        "x-molis-work-idempotency-key": randomUUID() },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 403, path);
    const refusal = await response.json() as { code: string; text_key: string; error: string };
    assert.equal(refusal.code, "assistant.scope", path);
    assert.ok(!refusal.error.includes("说明本周上线情况"), path);
    return refusal;
  };
  // A page outside the partition cannot learn whether the named card is real.
  const decision = await act(target + "/cards/absent/run", { revision: 1 });
  assert.equal(decision.text_key, "workbench.assistant.error.confirm-in-project");
  assert.equal((await act(target + "/undo/absent", {})).text_key, decision.text_key);
  for (const path of [attempt, target + "/take-back", target + "/control", "/api/assistant/send"]) {
    await act(path, { work_id: result.work.work_id, kind: "stop", subtask: {}, request_id: randomUUID() });
  }
  await act(target + "/control", { kind: "stop" });
  await act(target + "/draft", { draft: "replaced" });
  await act("/api/assistant/send", { work_id: result.work.work_id, text: "again", request_id: randomUUID() });
  await act("/api/assistant/send", { text: "same request", request_id: requestId });
  const current = await (await read(target, "")).json() as { work: { state: string; draft: string } };
  assert.equal(current.work.state, "running");
  assert.notEqual(current.work.draft, "replaced");
  text.end("ok");
  assert.equal(model.requests.length, 1);
});

test("S-assistant-stream: a source needs the original work, person, partition and round, even with a real material id", { timeout: 60_000 }, async t => {
  const original = "original line\nprivate tail";
  const { result, server, text } = await setup(t, [{ kind: "text", material_id: "read", explicit: true, title: "复盘", text: original }]);
  const read = (prefix = "", headers = {}, run = result.run_id) => fetch(
    server.origin + prefix + "/api/assistant/works/" + result.work.work_id + "/materials/read?run=" + encodeURIComponent(run!),
    { headers: { origin: server.origin, ...headers } });
  const allowed = await read();
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.json() as {material: {text: string}}).material.text, original);
  const missing = await read("", {}, "other");
  assert.equal(missing.status, 404);
  assert.equal((await missing.json() as { text_key: string }).text_key, "workbench.assistant.error.material-missing");
  const other = await server.createProject("Other work");
  for (const result of [await read("/projects/" + other.project_id), await read("", { "x-molis-plugin-page": "unbound" }),
    await read("", { "x-molis-context-page": "unbound" })]) {
    assert.equal(result.status, 403);
    assert.ok(!(await result.text()).includes("private tail"));
  }
  text.end("ok");
});

test("S-assistant-stream: a live round sends only projected deltas and a fresh read resumes without replay", { timeout: 60_000 }, async t => {
  const { subscribe, text, model, result } = await setup(t);
  const views = t.mock.method(AssistantService.prototype, "read");
  const stream = await frames(await subscribe());
  const first = await stream.until(frame => frame.type === "snapshot");
  assert.equal(first.type === "snapshot" && first.view.work.work_id, result.work.work_id);
  const board = await stream.until(frame => frame.type === "board");
  assert.ok(board.type === "board" && board.board.type === "view");
  assert.deepEqual(board.board.view.tasks, [], "an ordinary answer opens no tasks, even with a hand-back scope");
  const assistant = views.mock.calls.find(call => call.arguments[0] === result.work.work_id)?.this;
  assert.ok(assistant instanceof AssistantService);
  const objects = t.mock.method(assistant.reads, "workObjectPage");
  const actions = t.mock.method(ActionService.prototype, "discover");
  const initialReads = views.mock.callCount();
  text.write("周五");
  const started = await stream.until(frame => frame.type === "round" && frame.changes.some(c => c.type === "turns"));
  assert.ok(started.type === "round" && started.changes.some(c => c.type === "turns" && c.tail.entries.some(turn => turn.text === "周五")));
  text.write("上线，");
  const step = await stream.until(frame => frame.type === "round" && frame.changes.some(c => c.type === "turn-delta"));
  assert.ok(step.type === "round");
  const change = step.changes.find(c => c.type === "turn-delta");
  assert.ok(change && change.from === 2 && change.text === "上线，");
  assert.equal(stream.seen.filter(frame => frame.type === "snapshot").length, 1);
  assert.equal(views.mock.callCount(), initialReads, "neither a new paragraph nor a text delta rereads the entire work");
  assert.equal(objects.mock.callCount(), 0, "streaming words never reread referenced objects");
  assert.equal(actions.mock.callCount(), 0, "no cross-plugin capability discovery on the text path");
  assert.ok(!JSON.stringify(stream.seen).includes('"frozen"'));
  const again = await frames(await subscribe());
  const resumed = await again.until(frame => frame.type === "snapshot");
  assert.equal(resumed.type === "snapshot" && resumed.view.rounds.at(-1)?.turns.at(-1)?.text, "周五上线，");
  text.end("回归测试已通过。");
  const final = await again.until(frame => frame.type === "snapshot" && frame.view.work.state === "completed");
  assert.equal(final.type === "snapshot" && final.view.rounds.at(-1)?.turns.at(-1)?.text, "周五上线，回归测试已通过。");
  assert.equal(model.requests.length, 1);
});

test("S-assistant-stream: losing project access also hides the work in the Home list and old receipts", { timeout: 60_000 }, async t => {
  const { server, result, text, subscribe, loseProject, requestId } = await setup(t);
  const workId = result.work.work_id;
  const stream = await frames(await subscribe());
  await stream.until(frame => frame.type === "snapshot");
  const read = (path: string) => fetch(server.origin + "/api/assistant/" + path, { headers: { origin: server.origin } });
  const list = async () => {
    const response = await read("works");
    assert.equal(response.status, 200);
    return (await response.json() as { items: { work_id: string }[] }).items.map(row => row.work_id);
  };
  assert.ok((await list()).includes(workId));
  loseProject();
  text.write("private");
  await stream.until(frame => frame.type === "clear");
  assert.ok(!JSON.stringify(stream.seen).includes("private"));
  assert.ok(!(await list()).includes(workId));
  for (const path of ["works/" + workId, "requests/" + requestId]) assert.equal((await read(path)).status, 403);
  text.end();
});

test("S-assistant-stream: a new grant cannot release a snapshot held across revocation", { timeout: 60_000 }, t => heldSnapshot(t, false));
test("S-assistant-stream: a new grant cannot release failed response details held across revocation", { timeout: 60_000 }, t => heldSnapshot(t, true));

async function heldSnapshot(t: TestContext, failed: boolean) {
  const { server, host, result, text } = await setup(t);
  const captured = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  const original = AssistantService.prototype.read;
  let resumed = false;
  t.mock.method(AssistantService.prototype, "read", async function (this: AssistantService, ...args: Parameters<typeof original>) {
    const view = await original.apply(this, args);
    if (args[0] === result.work.work_id && !resumed) {
      captured.resolve(); await resume.promise;
      if (failed) throw new ActionError("assistant.pending_request", "Check the receipt", { details: { work: view.work } });
    }
    return view;
  });
  const permissions = host.permissions!.service, project_id = PERSONAL_SPACE_PROJECT_ID;
  const person = { project_id, principal: { kind: "human", entry: "workbench" } } as const;
  const grant = () => permissions.recordGrant(person, { scope: { kind: "partition", partitionId: project_id }, subjectKey: "assistant",
    capability: capability.action("assistant.events"), origin: "explicit_grant", lifespan: "permanent" });
  const initial = await grant();
  const read = () => fetch(server.origin + "/api/assistant/works/" + result.work.work_id, { headers: { origin: server.origin } });
  const held = read();
  try {
    await Promise.race([captured.promise, held.then(res => assert.fail("unexpected early response " + res.status))]);
    await permissions.revoke(person, initial.grantId);
    await grant();
  } finally { resume.resolve(); }
  const prior = await held;
  resumed = true;
  assert.equal(prior.status, 403);
  const body = await prior.text();
  assert.ok(!body.includes("说明本周上线情况"));
  assert.ok(!body.includes(result.work.work_id));
  const fresh = await read();
  assert.equal(fresh.status, 200);
  assert.ok((await fresh.text()).includes("说明本周上线情况"));
  text.end("ok");
}

test("S-assistant-stream: permission withdrawal cuts an idle board", { timeout: 60_000 }, async t => {
  const { subscribe, host, text } = await setup(t);
  const stream = await frames(await subscribe());
  const board = await stream.until(frame => frame.type === "board");
  assert.equal(board.type === "board" && board.board.type, "view", "an empty board must be readable");
  const permissions = host.permissions!.service, project_id = PERSONAL_SPACE_PROJECT_ID;
  const person = { project_id, principal: { kind: "human", entry: "workbench" } } as const;
  const client = { scope: { kind: "partition", partitionId: project_id }, subjectKey: subjectKeyOf({ kind: "mcp_client", clientId: randomUUID() }),
    capability: capability.clientUse } as const;
  await permissions.patchToggle(person, { ...client, enabled: true });
  await permissions.patchToggle(person, { ...client, enabled: false });
  text.write("still visible");
  await stream.until(frame => frame.type === "round" && frame.changes.some(change => change.type === "turns"));
  assert.ok(!stream.seen.some(frame => frame.type === "clear"), "disabling an outside caller preserves the person's work");
  const grant = await permissions.recordGrant(person, { scope: { kind: "partition", partitionId: project_id }, subjectKey: "assistant",
    capability: capability.action("assistant.events"), origin: "explicit_grant", lifespan: "permanent" });
  await permissions.revoke(person, grant.grantId);
  await stream.until(frame => frame.type === "clear");
  assert.equal((await stream.output.read()).done, true);
  text.end();
});

test("S-assistant-stream: another account cannot receive the next text", { timeout: 60_000 }, async t => {
  const { subscribe, text, changeAccount } = await setup(t);
  const restored = await frames(await subscribe());
  await restored.until(frame => frame.type === "snapshot");
  text.write("visible");
  await restored.until(frame => frame.type === "round" && frame.changes.some(change => change.type === "turns"));
  changeAccount();
  text.write("private");
  await restored.until(frame => frame.type === "clear");
  assert.equal((await restored.output.read()).done, true);
  assert.ok(!JSON.stringify(restored.seen).includes("private"));
  text.end();
});

test("S-assistant-stream: the material strip reads only related titles in the active partition and loses them on revocation", { timeout: 60_000 }, async t => {
  const { server, result, loseProject, text } = await setup(t, [
    { kind: "text", material_id: "minute", explicit: true, title: "纪要", text: "本周记录", object: { kind: "minute", id: "meeting" } },
  ]);
  const read = () => fetch(server.origin + "/api/assistant/related?kind=minute&id=meeting", { headers: { origin: server.origin } });
  const views = t.mock.method(AssistantService.prototype, "read");
  const response = await read();
  assert.equal(response.status, 200);
  const related = (await response.json() as { works: { work_id: string }[] }).works;
  assert.deepEqual(related.map(row => row.work_id), [result.work.work_id]);
  const reads = views.mock.callCount();
  loseProject();
  const denied = await read();
  assert.equal(denied.status, 403);
  assert.ok(!(await denied.text()).includes(result.work.work_id));
  assert.equal(reads, 0, "a material suggestion does not read or settle the whole conversation");
  text.end();
});
