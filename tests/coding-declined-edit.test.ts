// CUI-25 (specs/conversation-execution-ui §8.4, delivery 134-2), on a real Agent Host: a refusal in Coding from the review to the model, the
// page's record, a restart and the copy another device reads. What each kind of note leaves in a record is in run-note-boundary.test.ts.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, savedAgentHistoryView } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { visibleRun } from "../plugins/native/coding/dist/rounds.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { boardReport } from "./fixtures/board-report.js";
import { cogniaScriptedResponse as reply } from "./fixtures/cognia-model-response.js";
import { hostNotes } from "./fixtures/host-notes.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

// Without a reason too: the runtime's own sentence speaks of a policy, and a real model then asked the person to allow it again.
for (const reason of ["先别加这个文件", undefined]) test(`CUI-25: in Coding, an edit declined ${reason ? "with" : "without"} a reason reaches the model as the person's decision, writes nothing, and leaves neither the note nor its ids in the conversation, live or reopened`, { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "note-boundary-")), home = await mkdtemp(join(tmpdir(), "note-boundary-prompts-"));
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
  const heard: string[] = [];
  const endpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as { messages: unknown };
    heard.push(JSON.stringify(body.messages));
    if (heard.length === 1) return reply({ name: "board-open", input: { id: "label", title: "label", onFailure: "block-for-human" } });
    if (heard.length === 2) return reply({ name: "write", input: { path: "label.ts", text: "export const label = 1;\n" } });
    return heard.length === 3 ? reply(boardReport(heard[2]!, "label", "blocked", "你没有同意新建这个文件")) : reply(undefined, "没有新建这个文件。");
  });
  const prompts = await registeredCodingPrompts(home, owner.plugin_id);
  const open = async () => {
    const queue = new AgentReviewQueue({ permissions: testPermissionService() });
    const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: owner.plugin_id, appVersion: "1.0.0" }, storageRoot: join(home, "runtime"), reviewQueue: queue,
      modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
    const host = new AgentHost({ prompts, reviews: queue }); host.register(adapter);
    return { adapter, host, queue };
  };
  let at = await open();
  t.after(async () => { await at.adapter.close(); at.queue.close(); await rm(root, { recursive: true, force: true }); await rm(home, { recursive: true, force: true }); });
  const session = await at.adapter.createSession({ ...owner, title: "加常量" });
  const { ref } = await at.host.start("prologue", { ...owner, session, directory: { canonical_path: root, realpath_verified: true }, role_id: "builder", task: "新建 label.ts", session_title: "加常量" } as never,
    { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] });
  const review = await until(() => at.queue.list(owner.project_id, "pending")[0]);
  await at.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "reject", actor_id: owner.actor_id, ...(reason ? { note: reason } : {}) });
  await until(async () => (await at.adapter.read(ref)).phase === "completed");
  assert.equal(existsSync(join(root, "label.ts")), false, "nothing was written");
  const note = hostNotes(heard.at(-1)!).find(item => item.source === "review-rejected");
  assert.deepEqual([note?.review_id, note?.target, note?.reason], [review.review_id, "label.ts", reason ?? null], "the model hears whose decision it is, on what, and the reason");
  assert.equal(heard.length, 4, "it puts its step aside and answers once: no other call is made for it");
  const check = async (from: string) => {
    const run = visibleRun(await at.adapter.read(ref)), shown = JSON.stringify([run.turns, run.activity.map(step => step.output)]);
    for (const internal of ["The person declined this action", "BEGIN_HOST_", "review-rejected", "This effect is denied", review.review_id]) assert.ok(!shown.includes(internal), `${from}: ${internal}`);
    assert.ok(run.activity.some(step => step.name === "write" && step.ended_by === "person-declined"), `${from}: the step says it was declined`);
    assert.ok(run.turns.some(turn => turn.kind === "assistant" && turn.text === "没有新建这个文件。"), from);
  };
  await check("live");
  // The copy another device reads: what was said and done, without what was only for the model.
  const synced = savedAgentHistoryView(await at.adapter.savedHistory.read(session.session_id, owner, () => {}));
  const copy = synced.runs[0]!, copied = JSON.stringify(copy);
  // This round was started here without proof of who wrote its task: then no words are shown as the person's.
  assert.deepEqual([copy.requested, copy.turns.filter(turn => turn.kind !== "notice" && turn.text).map(turn => [turn.kind, turn.text])], [false, [["assistant", "没有新建这个文件。"]]]);
  assert.ok(copy.activity.some(step => step.name === "write" && step.target === "label.ts" && step.ended_by === "person-declined"), "the refused step reads as refused on the other device too");
  for (const internal of ["The person declined this action", "BEGIN_HOST_", "review-rejected", "This effect is denied", review.review_id]) assert.ok(!copied.includes(internal), `synced: ${internal}`);
  await at.adapter.close(); at.queue.close();
  at = await open();
  await at.adapter.readSession(session);
  await check("reopened");
});
