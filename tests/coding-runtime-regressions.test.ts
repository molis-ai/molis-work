import { compactionAnswer } from "./fixtures/compaction.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { artifactSubjectId, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { DEMO_PROJECT_ID } from "@molis-ai/molis-work-app-local-host";
import { codingSdkRuntime, codingToolResponse } from "./fixtures/coding-sdk-runtime.js";
import { cogniaModelResponse, planningResponse } from "./fixtures/cognia-model-response.js";
import { readyWithin } from "./fixtures/continuation-ready.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";
import { HOST_AGENT_CONTINUATION_READY_EVENT } from "@molis-ai/molis-work-contracts/platform/plugin";

const configuration = { intent: "execute", workspace_id: "work", provider_id: "fixture", model_id: "fixture" };
type Started = { run: { ref: AgentRunRef } };
type Delegated = { session: { session_id: string; runtime_session_id: string }; delegation: { delegation_id: string; revision: number }; delivery_unconfirmed?: boolean };
const body = <T>(result: Awaited<ReturnType<Awaited<ReturnType<typeof codingSdkRuntime>>["call"]>>): T => {
  assert.equal(result?.status, 200, JSON.stringify(result)); return result!.body as T;
};
const settle = (fixture: Awaited<ReturnType<typeof codingSdkRuntime>>, ref: AgentRunRef) => new Promise<AgentRunView>((resolve, reject) => {
  let off = () => {}; const timer = setTimeout(() => reject(new Error("real SDK round did not settle")), 15_000);
  off = fixture.adapter.observe(ref, view => { if (!["completed", "failed", "cancelled"].includes(view.phase)) return; clearTimeout(timer); queueMicrotask(() => off());
    if (view.phase === "completed") resolve(view); else reject(new Error(`SDK round ended as ${view.phase}: ${view.stop_reason}`)); });
});
const start = async (fixture: Awaited<ReturnType<typeof codingSdkRuntime>>, id: string, task: string, intent = "discuss") => {
  const opened = body<Started>(await fixture.call(`/sessions/${id}/runs`, { ...configuration, intent, task })); await settle(fixture, opened.run.ref); return opened.run.ref;
};
const until = async (description: string, check: () => boolean | Promise<boolean>, timeout = 15_000) => {
  for (const deadline = Date.now() + timeout; !await check();) { if (Date.now() >= deadline) throw new Error(description); await new Promise(resolve => setTimeout(resolve, 20)); }
};

// W2-18-CODING-DELEGATE-01: actual SDK outbox flush, delivery failure and reopen, preserving the same target and letter.
for (const fault of ["send-after-flush", "deliver"] as const) test(`delegation ${fault} preserves the original SDK letter and target for explicit retry`, { timeout: 30_000 }, async t => {
  const fixture = await codingSdkRuntime(t); await fixture.create("A"); body(await fixture.call("/sessions/A", { configuration }, "PATCH"));
  const messages = fixture.adapter.messages! as Required<Pick<NonNullable<typeof fixture.adapter.messages>, "sendForPeople" | "act">> & NonNullable<typeof fixture.adapter.messages>; let inject = true;
  if (fault === "send-after-flush") {
    const send = messages.sendForPeople.bind(messages);
    t.mock.method(messages, "sendForPeople", async (...args: Parameters<typeof send>) => { const result = await send(...args); if (inject) { inject = false; throw new Error("SDK outbox flushed; response lost"); } return result; });
  } else {
    const act = messages.act.bind(messages);
    t.mock.method(messages, "act", async (...args: Parameters<typeof act>) => { if (inject && args[2] === "deliver") { inject = false; throw new Error("delivery unavailable"); } return act(...args); });
  }
  const made = body<Delegated>(await fixture.call("/sessions/A/delegations", { title: "Original", task: "Keep exactly this task." }));
  assert.equal(made.delivery_unconfirmed, true); const target = made.session.session_id, source = fixture.sessions.get(DEMO_PROJECT_ID, "A").runtime_session_id!;
  const before = await messages.read(DEMO_PROJECT_ID, source); assert.equal(before.length, 1); assert.equal(before[0]!.state, "queued");
  assert.equal(fixture.sessions.get(DEMO_PROJECT_ID, target).state, "idle", "an uncertain send never archives the receiver");
  await fixture.reopenSdk();
  assert.deepEqual((await fixture.adapter.messages!.read(DEMO_PROJECT_ID, source)).map(letter => letter.message_id), [before[0]!.message_id]);
  body(await fixture.call(`/sessions/A/delegations/${before[0]!.message_id}`, { action: "deliver", expected_revision: before[0]!.history!.length }));
  const after = await fixture.adapter.messages!.read(DEMO_PROJECT_ID, source);
  assert.equal(after.length, 1); assert.equal(after[0]!.message_id, before[0]!.message_id); assert.equal(after[0]!.state, "delivered");
  assert.equal(fixture.sessions.list(DEMO_PROJECT_ID).length, 2); assert.equal(fixture.sessions.get(DEMO_PROJECT_ID, target).runtime_session_id, made.session.runtime_session_id);
});

// W2-18-CODING-DELEGATE-01: a known pre-send failure and a revoked original invocation have distinct recovery behavior.
test("a known pre-send SDK refusal archives its prepared target and produces no letter", async t => {
  const fixture = await codingSdkRuntime(t); await fixture.create("A"); body(await fixture.call("/sessions/A", { configuration }, "PATCH"));
  const create = fixture.adapter.createSession.bind(fixture.adapter);
  t.mock.method(fixture.adapter, "createSession", async (...args: Parameters<typeof create>) => { if (args[0].title.includes("Known refusal")) throw new Error("target session unavailable before send"); return create(...args); });
  const result = await fixture.call("/sessions/A/delegations", { title: "Known refusal", task: "Never sent." }); assert.ok(result && result.status >= 400);
  assert.deepEqual(await fixture.adapter.messages!.read(DEMO_PROJECT_ID), []);
  assert.deepEqual(fixture.sessions.list(DEMO_PROJECT_ID).map(record => record.session_id), ["A"], "the unaccepted draft is archived, not an active receiver");
});

test("revocation after an actual SDK send flush preserves the outbox but returns no protected target or letter", async t => {
  const fixture = await codingSdkRuntime(t); await fixture.create("A"); body(await fixture.call("/sessions/A", { configuration }, "PATCH")); let current = true;
  const messages = fixture.adapter.messages! as Required<Pick<NonNullable<typeof fixture.adapter.messages>, "sendForPeople">> & NonNullable<typeof fixture.adapter.messages>, send = messages.sendForPeople.bind(messages);
  t.mock.method(messages, "sendForPeople", async (...args: Parameters<typeof send>) => { const accepted = await send(...args); current = false; return accepted; });
  const assertCurrent = () => { if (!current) throw new Error("original delegation authority revoked"); };
  const result = await fixture.platform.router().dispatch({ method: "POST", pathname: "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/A/delegations", actor_id: "web-user", body: { title: "Revoked", task: "One original target." },
    execution: { beforeEffect: async () => assertCurrent(), assert_authority_current: assertCurrent } });
  assert.ok(result && result.status >= 400); assert.ok(result!.body && typeof result!.body === "object");
  assert.equal(Object.hasOwn(result!.body, "session"), false); assert.equal(Object.hasOwn(result!.body, "delegation"), false);
  const letters = await messages.read(DEMO_PROJECT_ID); assert.equal(letters.length, 1); assert.equal(letters[0]!.state, "queued");
  assert.equal(fixture.sessions.list(DEMO_PROJECT_ID).length, 2, "the already prepared receiver and actual SDK outbox are retained");
  body(await fixture.call(`/sessions/A/delegations/${letters[0]!.message_id}`, { action: "deliver" }));
  assert.equal((await messages.read(DEMO_PROJECT_ID)).length, 1);
});

// W2-18-CODING-BACKGROUND-01: real SDK command observation, owner cache preservation on failure, and recovery.
test("a failed SDK background read preserves the last actual command observation and marks it unreadable", { timeout: 30_000 }, async t => {
  const fixture = await codingSdkRuntime(t); await fixture.create("A"); let turn = 0;
  fixture.answerModel(async () => ++turn === 1 ? codingToolResponse("start-command", { executable: "node", argv: ["-e", "setTimeout(()=>{},30000)"] }) : cogniaModelResponse("The command is running in the background."));
  const started = body<Started>(await fixture.call("/sessions/A/runs", { ...configuration, task: "Start a controlled background command.", intent: "execute" }));
  await until("command approval did not appear", () => fixture.reviews.list(DEMO_PROJECT_ID, "pending").length > 0);
  for (const review of fixture.reviews.list(DEMO_PROJECT_ID, "pending")) await fixture.reviews.respond({ review_id: review.review_id, version: review.reference.version, actor_id: "web-user", decision: "approve" });
  await settle(fixture, started.run.ref); body(await fixture.call("/state"));
  await until("SYS-15-Q2: the independent observer did not record the command", () => fixture.sessions.backgroundOf("A")?.length === 1);
  const observed = fixture.sessions.backgroundOf("A"); assert.equal(observed?.length, 1);
  const failed = t.mock.method(fixture.adapter.background!, "read", async () => { throw new Error("SDK background observation unavailable"); });
  const unknown = body<{ sessions: Array<{ session_id: string; background_unreadable: boolean }> }>(await fixture.call("/state"));
  assert.equal(unknown.sessions.find(row => row.session_id === "A")?.background_unreadable, true); assert.deepEqual(fixture.sessions.backgroundOf("A"), observed);
  failed.mock.restore(); const recovered = body<{ sessions: Array<{ session_id: string; background_unreadable: boolean }> }>(await fixture.call("/state"));
  assert.equal(recovered.sessions.find(row => row.session_id === "A")?.background_unreadable, false); assert.deepEqual(fixture.sessions.backgroundOf("A"), observed);
});

// W2-18-CODING-WAKE-01: a persisted real SDK wait wakes on activation alone, despite four consecutive read failures.
// The loop's first read is the one that starts the runtime; a first read that fails ends a loop the activation started
// (W5-01-CODING-31, tests/coding-input-ports.test.ts), and a loop whose first read was answered keeps retrying. Since batch 32
// the loop waits for the Host's word between reads (`host.agent.continuation.ready@1`, no polling): here the first read
// answers nothing ready at that instant, the word comes, and the four failures come after it.
// The command ends while the plugin is stopped, so the wait is over on the record before the SDK reopens: a finished
// fact may start the next round by itself (specs/prologue-adoption §4.6.4). A command the restart cut off is not one: its
// result is unknown, so the step is held for the person (needs-reconciliation) and nothing is started.
test("Coding activation resumes a persisted SDK wait without opening a page and keeps retrying transient owner failures", { timeout: 100_000 }, async t => {
  const fixture = await codingSdkRuntime(t); await fixture.create("A"); let turn = 0; const requests: string[] = [];
  fixture.answerModel(async (_url: unknown, init: RequestInit) => {
    const wire = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    const messages = JSON.stringify(JSON.parse(wire).messages); requests.push(messages); turn++;
    // A wait hangs on a step this round holds (SDK): the round takes one up before it parks.
    if (turn === 1) return codingToolResponse("board-open", { id: "controlled-command", title: "Run the controlled command", onFailure: "block-for-human" });
    if (turn === 2) return codingToolResponse("start-command", { executable: "node", argv: ["-e", "setTimeout(()=>{},4000)"] });
    if (turn === 3) { const task = messages.match(/started (\S+) in the background/)?.[1]; assert.ok(task); return codingToolResponse("await-commands", { handles: [task], park: true, reason: "Wait for the controlled command." }); }
    return cogniaModelResponse(turn === 4 ? "Parked without polling." : "WOKE_FROM_PERSISTED_COMMAND");
  });
  const opened = body<Started>(await fixture.call("/sessions/A/runs", { ...configuration, task: "Start and park on a controlled command.", intent: "execute" }));
  await until("command approval did not appear", () => fixture.reviews.list(DEMO_PROJECT_ID, "pending").length > 0);
  for (const review of fixture.reviews.list(DEMO_PROJECT_ID, "pending")) await fixture.reviews.respond({ review_id: review.review_id, version: review.reference.version, actor_id: "web-user", decision: "approve" });
  await settle(fixture, opened.run.ref); const parked = (await fixture.adapter.collaboration!.read(DEMO_PROJECT_ID)).flatMap(view => view.wait ?? []); assert.equal(parked.length, 1); assert.equal(parked[0]!.state, "waiting");
  const installation = fixture.platform.supervisor.state("4195638c-0ef3-4d89-9f95-e97baad5e8c8")!; await fixture.platform.runtime.stop(installation.install_id!);
  await until("the command did not end the wait", async () => (await fixture.adapter.collaboration!.read(DEMO_PROJECT_ID))[0]?.continuation?.state === "eligible", 15_000);
  await fixture.reopenSdk(); const persisted = (await fixture.adapter.collaboration!.read(DEMO_PROJECT_ID))[0]!;
  assert.deepEqual([persisted.wait?.wait_id, persisted.wait?.state, persisted.continuation?.state], [parked[0]!.wait_id, "satisfied", "eligible"], "the wait is over on the record");
  assert.equal(turn, 4, "reopening asks no model");
  // The loop's reads of the project's waits (no session named): one answered with nothing, then four that fail, then the record.
  const original = fixture.adapter.collaboration!.read.bind(fixture.adapter.collaboration), answered = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(); let failures = 0, reads = 0;
  t.mock.method(fixture.adapter.collaboration!, "read", async (project: string, sessionId?: string) => {
    if (sessionId !== undefined) return original(project, sessionId);
    if (reads++ === 0) { answered.resolve(); return []; }
    if (failures < 4) { failures++; entered.resolve(); throw new Error("transient owner read failure"); }
    return original(project);
  });
  await fixture.platform.supervisor.restart("4195638c-0ef3-4d89-9f95-e97baad5e8c8"); await answered.promise;
  // The Host's word that the session may go on (what the Home's starter does for the runtime's start request): the loop reads again.
  const restarted = fixture.platform.supervisor.state("4195638c-0ef3-4d89-9f95-e97baad5e8c8")!;
  assert.ok(fixture.platform.hostEvents.notify({ plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: restarted.install_id! }, { event_type_id: HOST_AGENT_CONTINUATION_READY_EVENT, type_version: 1,
    payload: { runtime_id: "prologue", session_id: persisted.session_id, request_key: persisted.continuation!.request_key, wait_id: persisted.wait!.wait_id }, correlation_id: persisted.continuation!.request_key }));
  await entered.promise;
  // No HTTP/directory/session read starts this work: only the new plugin activation owns the loop.
  await until("activation stopped retrying or failed to resume the persisted wait", () => turn >= 5, 70_000);
  assert.equal(failures, 4); assert.match(requests[4]!, /the wait on your step is over/); assert.match(requests[4]!, /Wait for the controlled command/);
  // Taken up once: the round that went on holds it, and nothing is left to go on.
  await until("the wake did not take its wait up", async () => (await fixture.adapter.collaboration!.read(DEMO_PROJECT_ID))[0]?.wait === undefined);
  assert.deepEqual(await readyWithin(fixture.adapter.collaboration!, DEMO_PROJECT_ID, 0), []);
});

// W2-18-CODING-REPORT-01: current SDK inserted graph -> user verdict -> immutable report, including SDK reopening.
test("a real inserted SDK step and its verdict are saved in a fixed report that later evaluation cannot rewrite", { timeout: 45_000 }, async t => {
  const fixture = await codingSdkRuntime(t); await fixture.create("A");
  fixture.answerModel(planningResponse({ title: "One step", steps: [{ title: "Read", acceptance: "Record evidence" }], blockers: [] }));
  const planning = await start(fixture, "A", "Plan this task.", "plan");
  body(await fixture.call("/sessions/A/plan", { run_id: planning.run_id }));
  const confirmed = body<{ plan: { revision: number; confirmed: { version_uuid: string } } }>(await fixture.call("/sessions/A/plan/confirm", { expected_revision: 1 }));
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(); let turn = 0, execution: AgentRunRef;
  t.after(() => release.resolve());
  fixture.answerModel(async (_url: unknown, init: RequestInit) => {
    const wire = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    const request = JSON.parse(wire);
    const snapshot = compactionAnswer(request);
    if (snapshot !== undefined) return cogniaModelResponse(snapshot);
    assert.ok(request.tools?.length, "only a builder turn can advance the board");
    turn++;
    const system = JSON.stringify(request.system), project = system.match(/Confirmed plan on conversation board (\S+):/)?.[1], prefix = system.match(/cells (plan-\d+)\./)?.[1]; assert.ok(project && prefix);
    if (turn === 1) return codingToolResponse("board-read", { board: project });
    if (turn === 2) { entered.resolve(); await release.promise; return codingToolResponse("board-read", { board: project }); }
    // Progress is reported on a step the round holds (SDK): it takes each step up, then reports it finished.
    const step = `${prefix}.${turn < 5 ? "step-1" : "user-1"}`;
    if (turn === 3 || turn === 5) return codingToolResponse("board-open", { node: step });
    if (turn === 4 || turn === 6) {
      // The model reports against the SDK version returned by board-open. The page's version also counts Host amendments.
      const opened = [...JSON.stringify(request.messages).matchAll(/board (?:at|[^ ]+ at) version (\d+)/g)].at(-1);
      assert.ok(opened, "the SDK returned the version to the model");
      return codingToolResponse("board-report", { board: project, node: step, state: "succeeded", note: "Actual SDK step evidence", version: Number(opened[1]) });
    }
    return cogniaModelResponse("Both steps are reported.");
  });
  execution = body<Started>(await fixture.call("/sessions/A/runs", { ...configuration, task: "Execute the confirmed plan.", intent: "execute", plan_revision: confirmed.plan.revision, plan_version_uuid: confirmed.plan.confirmed.version_uuid })).run.ref;
  const finished = settle(fixture, execution);
  await Promise.race([entered.promise, finished.then(() => { throw new Error("SDK execution ended before the insertion barrier"); })]);
  const executing = await fixture.adapter.read(execution);
  const material = executing.frozen.text_materials.find(item => item.source_version_uuid === confirmed.plan.confirmed.version_uuid);
  assert.deepEqual(material?.subject, { kind: "coding_plan", id: "A" });
  assert.equal(material?.read_revision, String(confirmed.plan.revision));
  const acceptance = "New evidence: 完成条件：x < 10；由用户处理\n完成条件：x > 10";
  await fixture.adapter.collaboration!.revise(execution, { kind: "insert", after: "step-1", title: "Inserted test", acceptance }, "user");
  release.resolve(); await finished;
  const board = (await fixture.adapter.read(execution)).step_board!;
  assert.deepEqual(board.nodes.map(node => [node.id, node.state]), [["step-1", "succeeded"], ["user-1", "succeeded"]]);
  const persisted = body<{ taskboard_plans: { board: typeof board }[] }>(await fixture.call("/sessions/A/taskboard"));
  assert.deepEqual(persisted.taskboard_plans.map(item => item.board), [board]);
  const evaluation = `/sessions/A/runs/${execution.run_id}/steps/user-1`;
  body(await fixture.call(evaluation, { action: "accepted", taskboard_id: board.taskboard_id, board_version: board.version, expected_revision: 0, notes: "Verified inserted evidence." }));
  const path = `/sessions/A/runs/${execution.run_id}/report`, saved = body<{ report: { body_markdown: string; steps: { board: typeof board; verdicts: Record<string, { status: string }> } }; reference: ArtifactReference }>(await fixture.call(path, {}));
  const readVersion = (route: string, reference: ArtifactReference) => fixture.platform.router().dispatch({
    method: "GET", pathname: "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8" + route, actor_id: "web-user", query: { version_uuid: reference.version_uuid },
  });
  const plan = body<{ fixed: boolean; plan: { confirmed: ArtifactReference } }>(await readVersion("/sessions/A/plan", confirmed.plan.confirmed));
  assert.equal(plan.fixed, true);
  assert.deepEqual(plan.plan.confirmed, confirmed.plan.confirmed);
  assert.equal((await readVersion("/sessions/A/plan", saved.reference))?.status, 400);
  assert.deepEqual(body(await readVersion(path, saved.reference)), saved);
  assert.equal((await readVersion(path, confirmed.plan.confirmed))?.status, 400);
  const changePath = `/sessions/A/runs/${execution.run_id}/changeset`;
  const change = body<{ reference: ArtifactReference }>(await fixture.call(changePath, {}));
  assert.deepEqual(body(await readVersion(changePath, change.reference)), change);
  assert.equal((await readVersion(changePath, saved.reference))?.status, 400);
  assert.equal((await readVersion(changePath, { version_uuid: crypto.randomUUID() }))?.status, 400, "an unknown UUID must not fall back to the latest change");
  const found = body<{ artifacts: { reference: ArtifactReference }[] }>(await readVersion("/artifacts", saved.reference));
  assert.deepEqual(found.artifacts.map(entry => entry.reference), [saved.reference]);
  assert.ok(material?.title && saved.report.body_markdown.includes(material.title));
  assert.ok(!saved.report.body_markdown.includes(confirmed.plan.confirmed.version_uuid), "the report must show a title instead of a raw version UUID");
  assert.deepEqual(saved.report.steps.board, board); const criterionLines = saved.report.body_markdown.split("Inserted test\n")[1]!.split("\n");
  assert.ok(criterionLines[0]!.endsWith(acceptance.split("\n")[0]!));
  assert.equal(criterionLines[1], acceptance.split("\n")[1]);
  assert.deepEqual(board.nodes[1]!.inserted, { acceptance, author: { kind: "person", actor_id: "user" } });
  // The report is worded in the reader's language; the verdict it fixes is read from its saved evidence.
  assert.equal(saved.report.steps.verdicts["user-1"]?.status, "accepted"); assert.equal(Object.hasOwn(saved.report.steps, "unavailable_reason"), false);
  body(await fixture.call(evaluation, { action: "needs-work", taskboard_id: board.taskboard_id, board_version: board.version, expected_revision: 1, notes: "A later opinion." }));
  await fixture.reopenSdk(); assert.deepEqual(body(await fixture.call(path)), saved, "fixed report preserves its original graph, verdict, Markdown and version");
});

// Materials are exact references (materials-ui-contract §2); a fixed report is named by its subject and pinned to its version.
type Piece = { ref: { subject: { kind: string; id: string }; pin: { mode: string; version?: { version_uuid: string } } }; title: string };
const pick = (reference: ArtifactReference, title: string): Piece => ({
  ref: { subject: { kind: "artifact", id: artifactSubjectId(reference) }, pin: { mode: "fixed", version: { version_uuid: reference.version_uuid } } }, title });

// W2-18-CODING-DELIVERY-01: actual SDK letters, fixed reports and the next SDK Run's frozen material version (capacity 200 per C14).
test("200 materials refuse a new delivery without committing receipts; removing one permits acceptance and actual consumption", { timeout: 120_000 }, async t => {
  const fixture = await codingSdkRuntime(t); await fixture.create("A"); body(await fixture.call("/sessions/A", { configuration }, "PATCH"));
  fixture.answerModel(async () => cogniaModelResponse("DELIVERED_FIXED_TEXT"));
  const delegated = body<Delegated>(await fixture.call("/sessions/A/delegations", { title: "Report", task: "Produce fixed reports." })), target = delegated.session.session_id;
  const firstRun = await start(fixture, target, "Fixed report 0");
  const first = body<{ report: unknown; reference: ArtifactReference }>(await fixture.call(`/sessions/${target}/runs/${firstRun.run_id}/report`, {})), firstRef = first.reference;
  const template = fixture.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, firstRef)!;
  const references: Piece[] = [pick(firstRef, "Fixed report 0")];
  for (let index = 1; index < 200; index++) {
    // The 成果库 row holds no body (Coding keeps its report itself), so the seeds carry the saved report's body, which the 成果库 keeps for them.
    const seeded = (await keepLibraryVersion(fixture.home, fixture.artifacts, {
      project_id: DEMO_PROJECT_ID,
      artifact_id: `coding-report-seed-${index}`,
      version: 1,
      actor_id: template.created_by,
      artifact_type_id: template.artifact_type_id,
      schema_version: template.schema_version,
      producer: {
        plugin_id: template.producer_plugin_id,
        binding_signature: template.producer_binding_signature,
      },
      title: `Fixed report ${index}`,
      media_type: template.media_type,
      origin: template.origin,
      payload: first.report,
    })).artifact;
    references.push(pick({ version_uuid: seeded.version_uuid }, `Fixed report ${index}`));
  }
  body(await fixture.call("/sessions/A", { materials: references }, "PATCH"));
  const deliveredRun = await start(fixture, target, "The new delivered report."), result = body<{ delegation: { deliveries: Array<{ delivery_id: string; artifact: ArtifactReference }> } }>(
    await fixture.call(`/sessions/${target}/delegations/${delegated.delegation.delegation_id}/deliveries`, { run_id: deliveredRun.run_id, kind: "report" }));
  const delivery = result.delegation.deliveries[0]!, path = `/sessions/A/delegations/${delegated.delegation.delegation_id}/deliveries/${delivery.delivery_id}`;
  const source = fixture.sessions.get(DEMO_PROJECT_ID, "A").runtime_session_id!, before = await fixture.adapter.messages!.read(DEMO_PROJECT_ID, source);
  assert.ok((await fixture.call(path, { decision: "accept" }))!.status >= 400);
  assert.deepEqual(await fixture.adapter.messages!.read(DEMO_PROJECT_ID, source), before, "neither delivery nor parent letter advances at capacity");
  assert.deepEqual(body<{ materials: Piece[] }>(await fixture.call("/sessions/A")).materials, references);
  body(await fixture.call("/sessions/A", { materials: references.slice(1) }, "PATCH")); body(await fixture.call(path, { decision: "accept" }));
  const material = body<{ materials: Piece[] }>(await fixture.call("/sessions/A")).materials;
  assert.equal(material.length, 200); assert.deepEqual([material.at(-1)!.ref.subject.kind, material.at(-1)!.ref.subject.id], ["artifact", artifactSubjectId(delivery.artifact)]);
  const consumed = await start(fixture, "A", "Read all accepted materials.");
  const frozen = (await fixture.adapter.read(consumed)).frozen.text_materials;
  assert.ok(frozen.some(item => (item.source_version_uuid === delivery.artifact.version_uuid)
    || item.overflow_materials?.some(entry => entry.source_version_uuid === delivery.artifact.version_uuid)));
  // Already present at capacity: taking this exact version records acceptance and never adds a duplicate.
  const next = body<Delegated>(await fixture.call("/sessions/A/delegations", { title: "Existing", task: "Produce one report." }));
  const existingRun = await start(fixture, next.session.session_id, "Existing fixed report."), existing = pick(body<{ reference: ArtifactReference }>(await fixture.call(`/sessions/${next.session.session_id}/runs/${existingRun.run_id}/report`, {})).reference, "Existing fixed report");
  const included = [...material.slice(1), existing]; body(await fixture.call("/sessions/A", { materials: included }, "PATCH"));
  const handed = body<{ delegation: { deliveries: Array<{ delivery_id: string }> } }>(await fixture.call(`/sessions/${next.session.session_id}/delegations/${next.delegation.delegation_id}/deliveries`, { run_id: existingRun.run_id, kind: "report" }));
  body(await fixture.call(`/sessions/A/delegations/${next.delegation.delegation_id}/deliveries/${handed.delegation.deliveries[0]!.delivery_id}`, { decision: "accept" }));
  assert.deepEqual(body<{ materials: Piece[] }>(await fixture.call("/sessions/A")).materials, included);
});
