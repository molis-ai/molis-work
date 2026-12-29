import assert from "node:assert/strict";
import test from "node:test";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentPickedMaterialKey, type AgentPickedMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { roundOpening } from "../plugins/native/coding/src/round-opening.js";
import { checkCarried, codingMaterialKey, leftOutMentions, worktreeReads, worktreeSplit } from "../plugins/native/coding/src/materials.js";
import { requestData } from "./coding-request-data.js";
import { saveRound } from "../plugins/native/coding/src/rounds.js";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";

// 62-4B-1a: what the person named with @ for a round is kept with the round (`replay.mentions`), so redoing it, or going on from where it
// stopped, takes the same picks again with the session's own, each read as it is then. A read-only check carries only the original receipt and takes none of those picks.

test("62-4B-1a a repeat and a continuation from where it stopped take the round's @ picks again; a rerun check takes none", async t => {
  t.after(installTextForTest({ locale: "zh", packs: chinesePagePacks("coding") }));
  const values = new Map<string, string>();
  const storage = { get: (key: string) => values.get(key) ?? null, set: (key: string, value: string) => { values.set(key, value); }, delete: (key: string) => values.delete(key) };
  const context = { services: { storage } } as never;
  const record = { session_id: "s1", runtime_id: "prologue", runtime_session_id: "rs1" } as never;
  const ref = { session_id: "rs1", run_id: "r1" };
  const named: AgentPickedMaterial = { ref: { subject: { kind: "workspace_file", id: "ws:src/a.ts" }, pin: { mode: "current", read_revision: "a".repeat(64) },
    range: { anchor: "currentStreak", line: 3, length: 4 } }, title: "currentStreak", changed: "read-latest" };
  const picked: AgentPickedMaterial = { ref: { subject: { kind: "page", id: "p1" }, pin: { mode: "current", read_revision: "r1" } }, title: "Notes" };
  const activity = [{ name: "run-command", activity_kind: "command", call_id: "call-1", target: "node --check a.ts", state: "completed", command_end: 0 }];
  const actions = { invoke: async () => ({ ref, frozen: { text_materials: [] }, activity }) } as never;
  const open = (body: Record<string, unknown>) => roundOpening(context, actions, record, body, null, {});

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
  // A rerun of the round's check takes none.
  const check = await open({ continued_from: ref, rerun_check: "call-1" });
  assert.deepEqual([check.selectedMaterials, check.receipt.replay?.mentions], [[], undefined]);
  // A repeat without the ＋ pick it needs is refused, as before.
  await assert.rejects(open({ repeat_run_id: "r1" }), { text_key: "coding.turn.redo-unavailable" });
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

test("a read-only check revalidates its source on the first click, a retry, a skill change and a continuation", async t => {
  t.after(installTextForTest({ locale: "zh", packs: chinesePagePacks("coding") }));
  const values = new Map<string, string>();
  const storage = { get: (key: string) => values.get(key) ?? null, set: (key: string, value: string) => { values.set(key, value); }, delete: (key: string) => values.delete(key) };
  const context = { services: { storage } } as never;
  const record = { session_id: "s", runtime_id: "prologue", runtime_session_id: "rs" } as never;
  const ref = { session_id: "rs", run_id: "source" }, next = { session_id: "rs", run_id: "check" };
  const write = { name: "write", call_id: "w", activity_kind: "file-change", target: "a.ts", state: "completed" };
  const command = { name: "run-command", call_id: "c", activity_kind: "command", target: "pnpm test", state: "completed", command_end: 0 };
  const source = { ref, activity: [write], command_outputs: [] as { run_id: string; call_id: string }[] };
  const actions = { invoke: async (_action: unknown, [, asked]: [unknown, typeof ref]) => ({
    frozen: { text_materials: [], directory: { canonical_path: "/repo", realpath_verified: true } },
    ...(asked.run_id === ref.run_id ? source : { ref: next, activity: [] }),
  }) } as never;
  const open = (body: Record<string, unknown>) => roundOpening(context, actions, record, body, null, {});
  saveRound(storage, ref, { request: "Original edit", origin_task: "Original edit" });
  const project = { continued_from: ref, project_check: true };
  const one = { continued_from: ref, rerun_check: "c" };
  const repeat = { repeat_run_id: next.run_id }, resume = { continued_from: next, resume: "from-stop" };
  const changed = { text_key: "coding.round.card.check-changed" };
  const whole = await open(project);
  assert.deepEqual(requestData(whole.opening.text, "project_check"), { operation: "read_only_check", run: ref });
  assert.equal(whole.receipt.request, "只读检查");
  saveRound(storage, next, whole.receipt);
  for (const request of [repeat, resume]) assert.deepEqual((await open(request)).opening, whole.opening);
  source.command_outputs.push({ run_id: "source", call_id: "w:diagnostics" });
  await assert.rejects(open(project), changed);
  source.command_outputs.length = 0;
  source.activity.push(command, { ...write, call_id: "w2" });
  for (const request of [project, repeat, resume]) await assert.rejects(open(request), changed);
  const previous = await open(one);
  assert.deepEqual(requestData(previous.opening.text, "previous_check"), {
    operation: "read_only_check", run: ref, call_id: "c", tool: "run-command", target_summary: "pnpm test",
  });
  saveRound(storage, next, previous.receipt);
  for (const request of [repeat, resume]) assert.deepEqual((await open(request)).opening, previous.opening);
  source.activity.push({ ...command, call_id: "different" });
  for (const request of [one, repeat, resume]) await assert.rejects(open(request), changed);
  source.activity.pop();
  command.target = "another check";
  for (const request of [repeat, resume]) await assert.rejects(open(request), changed);
  source.activity.push({ ...command });
  await assert.rejects(open(one), changed);
});
