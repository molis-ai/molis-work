import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ended, command, wrote } from "./fixtures/coding-round.js";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentPickedMaterialKey, type AgentPickedMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { roundOpening } from "../plugins/native/coding/src/round-opening.js";
import { checkCarried, codingMaterialKey, leftOutMentions, worktreeReads, worktreeSplit } from "../plugins/native/coding/src/materials.js";
import { requestData } from "./coding-request-data.js";
import { saveRound } from "../plugins/native/coding/src/rounds.js";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";

function rounds(t: TestContext) {
  t.after(installTextForTest({ locale: "zh", packs: chinesePagePacks("coding") }));
  const values = new Map<string, string>();
  const storage = { get: (key: string) => values.get(key) ?? null, set: (key: string, value: string) => { values.set(key, value); }, delete: (key: string) => values.delete(key) };
  const context = { services: { storage } } as never;
  const record = { session_id: "s1", runtime_id: "prologue", runtime_session_id: "rs1" } as never;
  const ref = { session_id: "rs1", run_id: "r1" };
  const next = { ...ref, run_id: "r2" }, run = ended([], { ref, frozen: { text_materials: [] } });
  const replay = ended([], { ref: next, frozen: { text_materials: [] } });
  const session = { latest_run: run };
  const actions = { invoke: async (_action: unknown, [, asked]: [unknown, (typeof ref)?]) => !asked ? session : asked.run_id === ref.run_id ? run : replay } as never;
  const open = (body: Record<string, unknown>) => roundOpening(context, actions, record, body, null, {});
  return { open, storage, ref, next, run, replay, session, values };
}

test("62-4B-1a a repeat and a continuation from where it stopped take the round's @ picks again; a read-only check takes none", async t => {
  const { open, storage, ref, run } = rounds(t);
  const named: AgentPickedMaterial = { ref: { subject: { kind: "workspace_file", id: "ws:src/a.ts" }, pin: { mode: "current", read_revision: "a".repeat(64) },
    range: { anchor: "currentStreak", line: 3, length: 4 } }, title: "currentStreak", changed: "read-latest" };
  const picked: AgentPickedMaterial = { ref: { subject: { kind: "page", id: "p1" }, pin: { mode: "current", read_revision: "r1" } }, title: "Notes" };
  Object.assign(run, ended([wrote("a"), command("call-1", "node --check a.ts", 0), wrote("b")], { ref }));

  // The round the person sent: the @ pick is kept to go again; the ＋ pick is one a repeat must be sent again.
  const first = await open({ task: "修好它", materials: [named, picked] });
  assert.deepEqual([first.selectedMaterials, first.carriedMentions], [[named, picked], []]);
  assert.deepEqual([first.receipt.replay?.mentions, first.receipt.replay?.required_materials], [[named], [agentPickedMaterialKey(picked.ref)]]);
  saveRound(storage, ref, first.receipt);

  // A repeat with the ＋ pick sent again, and a continuation from where it stopped: both take the @ pick again, after the session's picks.
  assert.deepEqual((await open({ repeat_run_id: "r1", materials: [picked] })).selectedMaterials, [picked, named]);
  const onward = await open({ task: "接着做", continued_from: ref, continuation_line: "第 1 轮没有完成" });
  assert.deepEqual([onward.selectedMaterials, onward.carriedMentions], [[named], [named]], "carried, so the start leaves it out if it cannot be read now");
  assert.deepEqual(onward.receipt.replay?.mentions, [named], "and keeps them for the round after");
  // Sent again with the round, it goes once.
  const again = await open({ repeat_run_id: "r1", materials: [picked, named] });
  assert.deepEqual([again.selectedMaterials, again.carriedMentions], [[picked, named], []], "sent with this request, it is the person's own again");
  // Reading the previous check takes none.
  const check = await open({ continued_from: ref, read_check: { call_id: "call-1" } });
  assert.deepEqual([check.selectedMaterials, check.receipt.replay?.mentions], [[], undefined]);
  // A repeat without the ＋ pick it needs is refused, as before.
  await assert.rejects(open({ repeat_run_id: "r1" }), { text_key: "coding.turn.redo-unavailable" });
});

test("checking and resuming read only the source shown, even if another turn or check has arrived", async t => {
  const { open, storage, ref, next, run, replay, session, values } = rounds(t);
  const project = { continued_from: ref, read_check: "project" };
  const one = { continued_from: ref, read_check: { call_id: "c" } };
  const repeat = { repeat_run_id: next.run_id }, resume = { continued_from: next, resume: "from-stop" };
  const changed = { text_key: "coding.round.card.check-changed" };
  const write = wrote("a"), checked = command("c", "pnpm test", 0);
  const replaying = async (body: object, material: string, expected: object) => {
    const read = await open({ ...body });
    assert.deepEqual(requestData(read.opening.text, material), { operation: "read_only_check", run: ref, ...expected });
    assert.equal(read.receipt.request, "只读检查");
    saveRound(storage, next, read.receipt);
    session.latest_run = replay;
    for (const again of [repeat, resume]) assert.deepEqual((await open(again)).opening, read.opening);
  };
  Object.assign(run, ended([write], { ref }));
  await replaying(project, "project_check", {});
  await assert.rejects(open(project), changed, "the previous window no longer shows the newest turn");
  session.latest_run = run;
  Object.assign(run, { checks: { runs: [], unseen: 1 } });
  await assert.rejects(open(project), changed);
  await assert.rejects(open(repeat), changed);
  Object.assign(run, ended([write, checked, wrote("b")], { ref, checks: undefined }));
  await assert.rejects(open(resume), changed);
  await replaying(one, "previous_check", { call_id: "c", tool: "run-command", target_summary: "pnpm test" });
  for (const extra of [checked, command("different", "pnpm lint", 0)]) {
    Object.assign(run, { activity: [write, checked, extra, wrote("b")] });
    for (const again of [one, repeat, resume]) await assert.rejects(open(again), changed);
  }
  Object.assign(run, { activity: [write, { ...checked, target: "pnpm lint" }, wrote("b")] });
  for (const again of [repeat, resume]) await assert.rejects(open(again), changed);
  Object.assign(replay, { frozen: { role_id: "reader", text_materials: [{ material_id: "rerun-check" }] },
    original_input: { written_by: "person", text: "Fix the code" } });
  values.clear();
  await assert.rejects(open(resume), changed, "a lost receipt cannot turn a check into the previous development task");
});

test("62-4B-1a a carried @ pick that cannot be read now is left out and named to the round; any other refusal stands", async () => {
  const pick = (id: string): AgentPickedMaterial => ({ ref: { subject: { kind: "workspace_file", id: `ws:${id}` }, pin: { mode: "current", read_revision: "a".repeat(64) } }, title: id, changed: "read-latest" });
  const [kept, gone] = [pick("kept.ts"), pick("gone.ts")];
  let refusal: unknown;
  const context = { services: { actions: { invoke: async () => { if (refusal) throw refusal; return { materials: [] }; } } } } as never;
  refusal = new ActionError("agent.material_unreadable", "Picked materials could not be read", { text_key: "workbench.agent-host.error.material-unreadable",
    details: { failed_materials: [{ index: 1, key: codingMaterialKey(gone), title: "gone.ts", failure_kind: "not_found" }] } });
  const carried = await checkCarried(context, [kept, gone], {} as never);
  assert.deepEqual([carried.kept, carried.left], [[kept], [{ pick: gone, failure_kind: "not_found" }]]);
  assert.deepEqual(requestData(leftOutMentions(carried.left).text, "mentions_left_out"), { items: [{ title: "gone.ts", key: codingMaterialKey(gone), failure_kind: "not_found" }] },
    "named as data, in no person's words");
  refusal = new ActionError("actions.forbidden", "Not this plugin's", { text_key: "common.error.forbidden" });
  await assert.rejects(checkCarried(context, [kept], {} as never), { code: "actions.forbidden" });
  refusal = undefined;
  assert.deepEqual(await checkCarried(context, [kept, gone], {} as never), { kept: [kept, gone], left: [] });
});

test("62-4B-1a a round in a worktree reads its @ picks of the workspace there itself: they are left to it and listed as data; ＋ picks are read as ever", () => {
  const file: AgentPickedMaterial = { ref: { subject: { kind: "workspace_file", id: "ws:src/a.ts" }, pin: { mode: "current", read_revision: "a".repeat(64) } }, title: "src/a.ts", changed: "read-latest" };
  const folder: AgentPickedMaterial = { ref: { subject: { kind: "workspace_folder", id: "ws:src/lib" }, pin: { mode: "current", read_revision: "b".repeat(64) } }, title: "src/lib/", changed: "read-latest" };
  const definition: AgentPickedMaterial = { ref: { ...file.ref, range: { anchor: "currentStreak", line: 3, length: 4 } }, title: "currentStreak", changed: "read-latest" };
  const plus: AgentPickedMaterial = { ref: file.ref, title: "src/a.ts" };
  const note: AgentPickedMaterial = { ref: { subject: { kind: "page", id: "p1" }, pin: { mode: "current", read_revision: "r1" } }, title: "Notes", changed: "read-latest" };
  const all = [file, folder, definition, plus, note];
  assert.deepEqual(worktreeSplit(all, false), { read: all, own: [] }, "in the linked folder every pick is read by the Host");
  const split = worktreeSplit(all, true);
  assert.deepEqual(split, { read: [plus, note], own: [file, folder, definition] });
  assert.deepEqual(requestData(worktreeReads(split.own).text, "mentions_read_in_worktree"), { items: [{ path: "src/a.ts" }, { path: "src/lib/" }, { path: "src/a.ts", line: 3, name: "currentStreak" }] },
    "listed as data, in no person's words");
});
