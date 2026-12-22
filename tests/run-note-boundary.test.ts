// CUI-25/26 (specs/conversation-execution-ui §8.4, delivery 134-2): what the Host tells the model stays with the model. A run's record and
// the waiting list hold the person's own words, words a page wrote for them, or which note it was with its facts, never the model's wording.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { agentHostNoticeText, type AgentTurnView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, hostSupplement, savedAgentHistoryView } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { applyRunEvent, emptyPrologueStreamState, projectHostInput, queuedInput, supplementContext, supplementIdentity, type PrologueEvent, type SupplementContext } from "@molis-ai/molis-work-service-agent-host/testing";
import { groupEntries } from "../plugins/native/coding/src/browser/main/run-entries.js";
import { visibleRun } from "../plugins/native/coding/src/rounds.js";
import { shownInQueue, spokenTurns } from "../apps/local-host/src/assistant/assistant-present.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaScriptedResponse as reply } from "./fixtures/cognia-model-response.js";
import { hostNotes } from "./fixtures/host-notes.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const WORDING = "The person declined this action. Do not retry it.\nBEGIN_HOST_1\n{\"source\":\"review-rejected\",\"review_id\":\"prologue:p-1\"}\nEND_HOST_1";
const facts = (more: Partial<SupplementContext> = {}): SupplementContext => ({ clauses: [], named: [], categories: [], ...more });
const app = (more: Partial<Extract<PrologueEvent, { type: "prompt" }>> = {}): PrologueEvent =>
  ({ type: "prompt", role: "user", source: "app", key: "host.1", steerId: "s-1", text: WORDING, ...more });

/** The one turn an input leaves in the run's record, the way a live round and one read back both project it. */
function turnOf(event: PrologueEvent, kept?: SupplementContext): AgentTurnView {
  const index = { supplement: (_session: string, identity: string) => identity === supplementIdentity("host.1", WORDING) ? kept : undefined };
  const state = emptyPrologueStreamState();
  applyRunEvent(state, projectHostInput(index, "session", event), "2026-12-22T00:00:00.000Z");
  assert.equal(state.turns.length, 1);
  return state.turns[0]!;
}

test("CUI-25: a note of the Host's is in the record as which note it was and its facts, with its receipt, never its wording", () => {
  const declined = turnOf(app(), facts({ note: { notice: "review-declined" } }));
  assert.deepEqual([declined.kind, declined.text, declined.notice, declined.steer?.id], ["notice", "", "review-declined", "s-1"]);
  assert.ok(!JSON.stringify(declined).includes("prologue:p-1"), "nor the ids the model reads");
  const letter = turnOf(app(), facts({ note: { notice: "session-message", other_session: { title: "调用方" } } }));
  assert.deepEqual([letter.text, letter.notice, letter.other_session], ["", "session-message", { title: "调用方" }]);
  const plan = turnOf(app(), facts({ note: { notice: "plan-updated" } }));
  assert.deepEqual([plan.text, plan.notice], ["", "plan-updated"]);
  const unnamed = turnOf(app(), facts({ note: { notice: "session-message" } }));
  assert.deepEqual([unnamed.notice, unnamed.other_session], ["session-message", undefined]);
});

test("CUI-25: a Host input nothing was kept for says only that there was one, projected or not", () => {
  for (const kept of [undefined, facts()]) assert.deepEqual([turnOf(app(), kept).text, turnOf(app(), kept).notice], ["", "host-note"]);
  // A record read without the Host's index (a subtask's, an older run's) goes through the same last step.
  const state = emptyPrologueStreamState();
  applyRunEvent(state, app(), null);
  assert.deepEqual([state.turns[0]!.kind, state.turns[0]!.text, state.turns[0]!.notice], ["notice", "", "host-note"]);
});

test("CUI-25: the person's words the Host sent on with materials are the record's words; the wrapped materials are not", () => {
  const wrapped = app({ original: { text: "  只改\n  第二段  ", source: "person" } });
  for (const turn of [turnOf(wrapped, facts()), turnOf(wrapped)]) {
    assert.equal(turn.text, "  只改\n  第二段  ", "exactly as typed");
    assert.equal(turn.notice, undefined);
    assert.deepEqual(turn.steer?.original, { text: "  只改\n  第二段  ", source: "person" });
  }
});

test("CUI-25: what the person typed stays theirs even in the very wording of a Host note", () => {
  const typed = turnOf(app({ source: "person" }), facts({ note: { notice: "review-declined" } }));
  assert.deepEqual([typed.kind, typed.text, typed.notice], ["user", WORDING, undefined]);
});

test("CUI-25: words a page wrote for the person show as written, without what was sent along", () => {
  const sent = hostSupplement({ text: WORDING, key: "host.1", source: "host" }, [], [], undefined, undefined, "我已把浏览器交还给你");
  const turn = turnOf(app(), supplementContext(sent));
  assert.deepEqual([turn.kind, turn.text, turn.notice], ["notice", "我已把浏览器交还给你", undefined]);
});

test("CUI-25: the waiting list shows the same words as the record, and no wording of a note or of another conversation's report", () => {
  const index = { supplements: { [supplementIdentity("host.1", WORDING)]: facts({ note: { notice: "review-declined" } }) } };
  const shown = (input: Record<string, unknown>) => queuedInput(index, { inputId: "i-1", text: WORDING, key: "host.1", atMs: 1, ...input } as never);
  assert.deepEqual(shown({ source: "app" }), { input_id: "i-1", text: "", source: "host", key: "host.1" });
  assert.equal(shown({ source: "app", key: "unknown" }).text, "");
  assert.equal(shown({ source: "app", original: { text: "只改第二段", source: "person" } }).text, "只改第二段");
  assert.deepEqual(shown({ source: "peer" }), { input_id: "i-1", text: "", source: "peer", key: "host.1" }, "a report's frame is checked only by the round that takes it");
  assert.equal(shown({ source: "person" }).text, WORDING, "the person's words, whatever they look like");
  assert.deepEqual([shown({ source: "app" }), shown({ source: "peer" }), shown({ source: "person" })].map(shownInQueue), [false, true, true], "a note no page lists does not hold up a new conversation either");
});

test("CUI-25: both pages word a message, a priority and a plan change, and leave out a decision its step already shows", () => {
  const turn = (id: string, more: Partial<AgentTurnView>): AgentTurnView => ({ turn_id: id, kind: "notice", text: "", at: null, ...more });
  const turns = [turn("declined", { notice: "review-declined" }), turn("unknown", { notice: "host-note" }),
    turn("letter", { notice: "session-message", other_session: { title: "调用方" } }), turn("priority", { notice: "session-priority", other_session: { title: "调用方" } }), turn("plan", { notice: "plan-updated" })];
  const kept = ["letter", "priority", "plan"];
  assert.deepEqual(groupEntries({ turns, activity: [] } as never).flatMap(group => group.kind === "turn" ? [group.value.turn_id] : []), kept, "Coding");
  assert.deepEqual(spokenTurns(turns, {}, "").map(item => item.turn_id), kept, "the Assistant");
  for (const locale of ["zh", "en", "ja"]) {
    const read = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
    for (const item of turns.slice(2)) {
      const text = agentHostNoticeText(item, read)!;
      assert.ok(text && !/[{}]/.test(text), `${locale}: ${text}`);
      assert.equal(text.includes("调用方"), item.turn_id !== "plan", `${locale}: ${text}`);
    }
    for (const item of turns.slice(0, 2)) assert.equal(agentHostNoticeText(item, read), undefined);
    for (const notice of ["session-message", "session-priority"] as const) {
      const unnamed = agentHostNoticeText({ notice }, read)!;
      assert.ok(unnamed && !/[{}]|「」|“”/.test(unnamed), `${locale}: a conversation with no title yet is not named by an empty one: ${unnamed}`);
    }
  }
});

test("CUI-25: a step the person declined keeps that it was declined, not the runtime's sentence about it", () => {
  const state = emptyPrologueStreamState();
  applyRunEvent(state, { type: "tool-call", call: { id: "c1", name: "write-file", input: { path: "a.ts" } } }, null);
  applyRunEvent(state, { type: "tool-result", callId: "c1", name: "write-file", outcome: "failed", errorCode: "EFFECT_NOT_AUTHORIZED", deniedBy: "person",
    text: "EFFECT_NOT_AUTHORIZED: This effect is denied; only an authorized effect may be dispatched." }, null);
  const [step] = state.activity;
  assert.deepEqual([step!.state, step!.ended_by, step!.error_code, step!.output, step!.output_truncated], ["failed", "person-declined", "EFFECT_NOT_AUTHORIZED", "", false]);
  applyRunEvent(state, { type: "tool-call", call: { id: "c2", name: "read-file", input: { path: "b.ts" } } }, null);
  applyRunEvent(state, { type: "tool-result", callId: "c2", name: "read-file", outcome: "failed", errorCode: "FILE_NOT_FOUND", text: "b.ts does not exist" }, null);
  assert.equal(state.activity[1]!.output, "b.ts does not exist", "a real failure keeps its text");
});

test("CUI-25: in Coding, an edit declined with a reason reaches the model, writes nothing, and leaves neither the note nor its ids in the conversation, live or reopened", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "note-boundary-")), home = await mkdtemp(join(tmpdir(), "note-boundary-prompts-"));
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, reason = "先别加这个文件";
  const heard: string[] = [];
  const endpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as { messages: unknown };
    heard.push(JSON.stringify(body.messages));
    if (heard.length === 1) return reply({ name: "board-open", input: { id: "label", title: "label", onFailure: "block-for-human" } });
    return heard.length === 2 ? reply({ name: "write", input: { path: "label.ts", text: "export const label = 1;\n" } }) : reply(undefined, "没有新建这个文件。");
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
  const { ref } = await at.host.start("prologue", { ...owner, session, directory: { canonical_path: root, realpath_verified: true }, role_id: "builder", task: "把 label 改成 2", session_title: "加常量" } as never,
    { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] });
  const review = await until(() => at.queue.list(owner.project_id, "pending")[0]);
  await at.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "reject", actor_id: owner.actor_id, note: reason });
  await until(async () => (await at.adapter.read(ref)).phase === "completed");
  assert.equal(existsSync(join(root, "label.ts")), false, "nothing was written");
  const note = hostNotes(heard.at(-1)!).find(item => item.source === "review-rejected");
  assert.deepEqual([note?.review_id, note?.reason], [review.review_id, reason], "the model hears the decision and the reason");
  const check = async (from: string) => {
    const run = visibleRun(await at.adapter.read(ref) as never) as Parameters<typeof groupEntries>[0], shown = JSON.stringify(groupEntries(run));
    for (const internal of ["The person declined this action", "BEGIN_HOST_", "review-rejected", "This effect is denied", review.review_id]) assert.ok(!shown.includes(internal), `${from}: ${internal}`);
    assert.ok(run.activity.some(step => step.name === "write" && step.ended_by === "person-declined"), `${from}: the step says it was declined`);
    assert.ok(run.turns.some(turn => turn.kind === "assistant" && turn.text === "没有新建这个文件。"), from);
  };
  await check("live");
  // The copy another device reads: what was said and done, without what was only for the model.
  const synced = savedAgentHistoryView(await at.adapter.savedHistory.read(session.session_id, owner, () => {}));
  assert.deepEqual(synced.runs[0]!.messages.filter(message => message.role !== "tool").map(message => [message.role, message.text]), [["user", "新建 label.ts"], ["assistant", "没有新建这个文件。"]]);
  await at.adapter.close(); at.queue.close();
  at = await open();
  await at.adapter.readSession(session);
  await check("reopened");
});
