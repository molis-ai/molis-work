import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, releaseProjectPlugins, handleProjectPluginHttp, openProjectVersionStores, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { KnowledgeReadRequest, KnowledgeReadResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import { checkPickedMaterials } from "@molis-ai/molis-work-service-agent-host/testing";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { fakeKnowledgeReader, pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import { artifactSubjectId } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { createRequire } from "node:module";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
// The SDK's own delivery stands behind the messages capability: a real Runtime on the SDK's in-memory test Host, so its rules,
// not a copy of them, decide each move.
const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { createRuntime } = await import(requireSdk.resolve("@prologue/sdk"));
const { createMemoryHost } = await import(requireSdk.resolve("@prologue/sdk/testing"));

test("委派与交付走会话间的信：只由对应一方推进，发送即开始，交付可退回再交，收下后成为下一轮材料；结束后的答复只记录；重启后回执不变；旧记录只读", async () => {
  const root = mkdtempSync(join(tmpdir(), "coding-cooperation-http-")), dbPath = join(root, "board.db");
  await seedConfiguredModels(root); seedDemoBoard(dbPath); let store = new LocalProjectDatabase(dbPath);
  // Reading a delivered report back asks the Home's permission service, as every Host has one (S-asset-bytes).
  const residentHost = new MolisWorkLocalHost({ homeDirectory: root, membersWithoutCatalog: "every shipped plugin" });
  await codingSessions(root, DEMO_PROJECT_ID).create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "A", title: "发起的会话", runtime_id: "prologue", at: new Date().toISOString() });
  const at = new Date().toISOString(), runs = new Map<string, { ref: { session_id: string; run_id: string } }>();
  const sdk = await createRuntime({ app: { appId: "c0a8d7e2-0f6b-4f2e-9a51-5d3f3c1b7e44", appVersion: "1.0.0" }, host: createMemoryHost(), preset: "local-agent" });
  const box = sdk.delivery;
  const sdkSessions: string[] = [], session = (id: string) => ({ kind: "session", id, revision: 1 }), letter = (id: string) => ({ kind: "envelope", id, revision: 1 });
  // A person's move on a letter, for its own recipient: the SDK reads the time and keeps who and why on the letter's history.
  const act = (id: string, action: "deliver" | "accept" | "reject" | "complete" | "note", detail: Record<string, unknown>) =>
    box.acknowledge({ envelope: letter(id), recipient: box.get(letter(id)).to, action, detail });
  // What the Host's messages port shows of an envelope.
  const message = (envelope: any) => ({ message_id: envelope.ref.id, from_session: envelope.from.id, to_session: envelope.to.id, from_title: "", to_title: "", kind: envelope.kind,
    body: envelope.body, state: envelope.state, sent_at_ms: envelope.sentAtMs, ...(envelope.inReplyTo ? { in_reply_to: envelope.inReplyTo.id } : {}),
    ...(envelope.audience === "people" ? { audience: "people" } : {}), ...(envelope.attachments.length ? { attachments: envelope.attachments } : {}),
    history: envelope.history.map((one: any) => ({ event: one.event, state: one.state, at_ms: one.atMs, ...(one.by ? { by: one.by } : {}), ...(one.note ? { note: one.note } : {}),
      ...(one.attachments?.length ? { attachments: one.attachments } : {}), ...(one.late ? { late: true } : {}) })), hops: envelope.hops });
  const view = (ref: { session_id: string; run_id: string }) => ({ ref, phase: "completed", started_at: at, ended_at: at,
    frozen: { role_id: "builder", execution: "operate", model_id: "m", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null, directory: { canonical_path: root, realpath_verified: true } },
    turns: [{ turn_id: "u", kind: "user", text: "补测试", at }, { turn_id: "a", kind: "assistant", text: "三个测试已补，全部通过。", at }],
    activity: [], usage: { tokens: { input: 10, output: 5 } }, awaiting_input: [], command_outputs: [] });
  const deliveredReport = (asked: KnowledgeReadRequest): KnowledgeReadResponse => {
    const subject = asked.subject as ActionSubject, text = "三个测试已补，全部通过。";
    return { subject, ref: null, revision: "1", title: `报告 ${subject.id}`, layer: "original", text, start: 0, end: text.length, start_line: 1, end_line: 1, total_lines: 1,
      remaining: 0, owner_truncated: false, round_chars_left: null };
  };
  const agentHost = { async invoke<Input, Output>(definition: { capability_id: string }, args: Input): Promise<Output> {
    const input = args as any[];
    if (definition.capability_id === projectDirectoryActions.get.capability_id) return [{ workspace_id: "w", canonical_path: root }] as Output;
    if (definition.capability_id === agent.listRuntimes.capability_id) return [{ runtime_id: "prologue", capabilities: { "session.message": "supported" } }] as Output;
    if (definition.capability_id === agent.availableRoles.capability_id) return [{ role_id: "builder", available: true }] as Output;
    if (definition.capability_id === agent.listActions.capability_id) return [] as Output;
    if (definition.capability_id === agent.createSession.capability_id) { sdkSessions.push((await sdk.sessions.create({ title: "sdk" })).ref.id); return { runtime_id: "prologue", session_id: sdkSessions.at(-1) } as Output; }
    if (definition.capability_id === agent.startRun.capability_id) { const ref = { session_id: input[1].session.session_id, run_id: `r${runs.size + 1}` }; runs.set(ref.run_id, { ref }); return { ref, frozen: view(ref).frozen } as Output; }
    if (definition.capability_id === agent.readSession.capability_id) return { runs: [...runs.values()].filter(run => run.ref.session_id === input[0].session_id).map(run => run.ref) } as Output;
    if (definition.capability_id === agent.readMessages.capability_id) return [...box.list({ from: session(input[1]) }), ...box.list({ to: session(input[1]) })].sort((a: any, b: any) => a.sentAtMs - b.sentAtMs).map(message) as Output;
    if (definition.capability_id === agent.sendPeopleMessage.capability_id) {
      const sent = input[1];
      return message(await box.post({ from: session(sent.from_session), to: session(sent.to_session), kind: sent.kind, body: sent.body, audience: "people", by: "web-user", idempotencyKey: crypto.randomUUID(),
        attachments: sent.attachments ?? [], ...(sent.in_reply_to ? { inReplyTo: letter(sent.in_reply_to) } : {}), ...(sent.ttl_ms ? { ttlMs: sent.ttl_ms } : {}), ...(sent.hops !== undefined ? { hops: sent.hops } : {}) })) as Output;
    }
    if (definition.capability_id === agent.actOnPeopleMessage.capability_id) {
      const [, id, action, detail = {}] = input, how = { by: "web-user", ...detail };
      return message(action === "cancel" ? await box.withdraw(letter(id), how)
        : action === "record" ? await act(id, "note", { ...how, event: detail.event ?? "note" }) : await act(id, action, how)) as Output;
    }
    if (definition.capability_id === agent.readBackground.capability_id) return [] as Output;
    if (definition.capability_id === agent.readRun.capability_id) return view(input[1]) as Output;
    if (definition.capability_id === agent.listSubagents.capability_id) return [] as Output;
    // What was delivered is checked before it is taken, as the Host checks Coding's picks: read through knowledge.read as Coding.
    if (definition.capability_id === agent.checkMaterials.capability_id) return await checkPickedMaterials(args as never, { knowledge: async asked => deliveredReport(asked),
      materials: async () => assert.fail("a delivered report is not a project folder file") }) as Output;
    throw new Error(`Unexpected capability ${definition.capability_id}`);
  } };
  const host = () => withFakeAgentHost({ store, ...openProjectVersionStores(store), homeDirectory: root, projectId: DEMO_PROJECT_ID, actions: fakeKnowledgeReader(pluginActions(store, DEMO_PROJECT_ID), subject => ({ title: `报告 ${subject.id}`, text: "三个测试已补，全部通过。", revision: "1" })), actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value,
    agentHost });
  const server = createServer((request, response) => { void handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), host()).catch(error => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const call = async (path: string, method = "GET", body?: unknown) => {
    const result = await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8${path}`, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    return { status: result.status, body: await result.json() };
  };
  try {
    const configuration = { intent: "execute", provider_id: "p", model_id: "m", workspace_id: "w" };
    assert.equal((await call("/sessions/A", "PATCH", { configuration })).status, 200);
    const made = await call("/sessions/A/delegations", "POST", { title: "补测试", task: "为 checkInCount 补三个边界测试" });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const id = made.body.delegation.delegation_id, C = made.body.session.session_id;
    assert.equal(made.body.delegation.state, "delivered");
    // Decision 90: the title is kept as given; that the session was made for a delegation is a field of its own, never words in the title.
    assert.deepEqual([made.body.session.title, made.body.session.delegated], ["补测试", true]);
    // A letter for the people of the two sessions, never shown among the models' letters.
    const sent = box.get(letter(id));
    assert.deepEqual([sent.audience, sent.kind, sent.from.id, sent.to.id, JSON.parse(sent.body)], ["people", "request", sdkSessions[0], sdkSessions[1], { title: "补测试", task: "为 checkInCount 补三个边界测试" }]);
    assert.deepEqual((await call("/sessions/A/messages")).body.messages, []);
    const target = (await call(`/sessions/${C}`)).body;
    assert.equal(target.draft, "为 checkInCount 补三个边界测试", "the task waits as a draft; nothing runs");
    assert.deepEqual(target.configuration, configuration, "the work happens where the asking session works");
    assert.equal(runs.size, 0);

    assert.equal((await call(`/sessions/A/delegations/${id}`, "POST", { action: "accept" })).status, 400, "only the receiving session accepts");
    assert.equal((await call(`/sessions/${C}/delegations/${id}`, "POST", { action: "cancel" })).status, 400, "only the asking session cancels");
    // P1-07: rejecting a delegation with no reason is allowed (test on a separate delegation so `id` stays open for delivery tests).
    // Its title is long: a delegation's title, like every session title, has no length of its own and is kept whole (decision 91).
    const longTitle = Array.from({ length: 80 }, (_, i) => `可选理由 ${i}`).join("，");
    const declinedMade = await call("/sessions/A/delegations", "POST", { title: longTitle, task: "直接拒绝无需理由" });
    assert.equal(declinedMade.status, 200, JSON.stringify(declinedMade.body));
    assert.equal(declinedMade.body.session.title, longTitle, "the long delegation title is the new session's title, whole");
    const declinedRes = await call(`/sessions/${declinedMade.body.session.session_id}/delegations/${declinedMade.body.delegation.delegation_id}`, "POST", { action: "reject" });
    assert.equal(declinedRes.status, 200, JSON.stringify(declinedRes.body));
    assert.equal(declinedRes.body.delegation.state, "rejected");
    // An untitled delegation keeps the plain untitled marker, so its first round names it like any session's. Turning it down, a
    // reason is kept whole on the letter, or refused in so many words where the letter could not keep it whole: never cut (decision 91).
    const untitled = await call("/sessions/A/delegations", "POST", { task: "没写标题的委派" });
    assert.equal(untitled.status, 200, JSON.stringify(untitled.body));
    assert.deepEqual([untitled.body.session.title, untitled.body.session.untitled, untitled.body.session.delegated], ["", true, true]);
    const untitledDelegations = (await call("/sessions/A/delegations")).body;
    const untitledOutgoing = untitledDelegations.outgoing.find((item: { delegation_id: string }) => item.delegation_id === untitled.body.delegation.delegation_id);
    assert.deepEqual(
      [untitledOutgoing?.to?.session_id, untitledOutgoing?.to?.title, untitledOutgoing?.to?.untitled, untitledOutgoing?.to?.delegated],
      [untitled.body.session.session_id, "", true, true],
      "live untitled delegation target preserves empty title + untitled/delegated metadata instead of looking gone",
    );
    const untitledRelated = untitledDelegations.related.find((item: { session_id: string }) => item.session_id === untitled.body.session.session_id);
    assert.deepEqual(
      [untitledRelated?.title, untitledRelated?.untitled, untitledRelated?.delegated],
      ["", true, true],
      "related session metadata preserves untitled/delegated flags for live untitled sessions",
    );
    const untitledPath = `/sessions/${untitled.body.session.session_id}/delegations/${untitled.body.delegation.delegation_id}`;
    assert.equal((await call(untitledPath, "POST", { action: "reject", reason: "这次不接。".repeat(2_000) })).status, 400, "too long for the letter: refused, not cut");
    const reason = "这次不接，原因写得比较长。".repeat(100);
    const declined = await call(untitledPath, "POST", { action: "reject", reason });
    assert.equal(declined.status, 200, JSON.stringify(declined.body));
    assert.equal(declined.body.delegation.receipts.at(-1).note, reason, "the reason is on the letter whole");
    // Looks similar but is not: a session the person named with the delegation word is an ordinary session.
    await codingSessions(root, DEMO_PROJECT_ID).create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "named-like", title: "委派：补测试", runtime_id: "prologue", at: new Date().toISOString() });
    assert.equal((await call("/sessions/named-like")).body.session.delegated, false);
    assert.equal((await call("/sessions/A")).body.session.delegated, false, "the asking session was not made for a delegation");
    assert.equal((await call(`/sessions/${C}/delegations/${id}/deliveries`, "POST", { run_id: "r1", kind: "report" })).status, 400, "nothing to deliver before a round ran");

    const started = await call(`/sessions/${C}/runs`, "POST", { task: target.draft, intent: "execute", provider_id: "p", model_id: "m", workspace_id: "w" });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    let seen = (await call(`/sessions/A/delegations`)).body.outgoing.find((item: { delegation_id: string }) => item.delegation_id === id);
    assert.equal(seen.state, "committing");
    assert.deepEqual(seen.receipts.map((receipt: { event: string }) => receipt.event), ["submitted", "delivered", "accepted", "started"]);
    assert.equal(seen.receipts[2].note, "发送首条消息即表示接受委派");

    const first = await call(`/sessions/${C}/delegations/${id}/deliveries`, "POST", { run_id: "r1", kind: "report", note: "已补三个测试" });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const delivery = first.body.delegation.deliveries[0];
    assert.deepEqual(delivery.artifact, (await call(`/sessions/${C}/runs/r1/report`)).body.reference, "the round's report was fixed and handed over");
    // P1-07: returning a delivery without a reason is allowed; returning with a reason still surfaces it to the receiver.
    const backNoReason = await call(`/sessions/A/delegations/${id}/deliveries/${delivery.delivery_id}`, "POST", { decision: "reject" });
    assert.equal(backNoReason.status, 200, JSON.stringify(backNoReason.body));
    assert.equal(backNoReason.body.delegation.state, "committing");
    assert.equal((await call(`/sessions/${C}/delegations`)).body.incoming.deliveries[0].reason, undefined);
    const retryDeliver = await call(`/sessions/${C}/delegations/${id}/deliveries`, "POST", { run_id: "r1", kind: "report", note: "再发一次" });
    assert.equal(retryDeliver.status, 200, JSON.stringify(retryDeliver.body));
    const back = await call(`/sessions/A/delegations/${id}/deliveries/${retryDeliver.body.delegation.deliveries[1].delivery_id}`, "POST", { decision: "reject", reason: "缺少跨习惯的用例" });
    assert.equal(back.body.delegation.state, "committing", "a returned delivery leaves the work with the other session");
    const incoming = (await call(`/sessions/${C}/delegations`)).body.incoming;
    assert.equal(incoming.deliveries[1].reason, "缺少跨习惯的用例", "the receiving side sees why");

    await call(`/sessions/${C}/runs`, "POST", { task: "补上跨习惯的用例", intent: "execute", provider_id: "p", model_id: "m", workspace_id: "w" });
    const second = await call(`/sessions/${C}/delegations/${id}/deliveries`, "POST", { run_id: "r2", kind: "report", note: "补了跨习惯" });
    const again = second.body.delegation.deliveries[2];
    const taken = await call(`/sessions/A/delegations/${id}/deliveries/${again.delivery_id}`, "POST", { decision: "accept" });
    assert.equal(taken.status, 200, JSON.stringify(taken.body));
    assert.equal(taken.body.delegation.state, "completed");
    const materials = (await call("/sessions/A")).body.materials;
    assert.deepEqual(materials.map((item: { ref: { subject: { kind: string; id: string }; pin: { mode: string } } }) => [item.ref.subject.kind, item.ref.subject.id, item.ref.pin.mode]),
      [["artifact", artifactSubjectId(again.artifact), "fixed"]],
      "what was taken is attached to the next round as a piece of project knowledge, at its fixed version (PMAT-18)");

    const late = await call(`/sessions/A/delegations/${id}`, "POST", { action: "cancel" });
    assert.equal(late.status, 400); assert.deepEqual([late.body.code, late.body.text_key], ["coding.cooperation_ended", "coding.server.delegation-ended"]);

    await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); store = new LocalProjectDatabase(dbPath);
    seen = (await call(`/sessions/A/delegations`)).body.outgoing.find((item: { delegation_id: string }) => item.delegation_id === id);
    assert.equal(seen.state, "completed", "state survives a restart");
    assert.deepEqual(seen.receipts.map((receipt: { event: string; recorded_only?: boolean }) => receipt.event + (receipt.recorded_only ? "*" : "")),
      ["submitted", "delivered", "accepted", "started", "delivery-sent", "delivery-rejected", "delivery-sent", "delivery-rejected", "delivery-sent", "delivery-accepted", "cancelled*"]);
    const related = (await call(`/sessions/A/delegations`)).body.related;
    assert.ok(related.some((item: { session_id: string; relation: string[] }) => item.session_id === C && JSON.stringify(item.relation) === JSON.stringify(["已委派给该会话", "引用了该会话的成果"])));
    // What the delivery was is on the reply: the fixed report it carried, and why the first was returned.
    const replies = box.list({ from: session(sdkSessions[1]!) });
    assert.deepEqual(replies.map((reply: any) => [reply.kind, reply.inReplyTo.id, reply.state, reply.attachments[0].id]),
      [["reply", id, "rejected", delivery.artifact.version_uuid], ["reply", id, "rejected", delivery.artifact.version_uuid], ["reply", id, "completed", again.artifact.version_uuid]]);

  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await sdk.shutdown(); await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); await residentHost.close(); rmSync(root, { recursive: true, force: true }); }
});
