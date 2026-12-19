import assert from "node:assert/strict";
import test from "node:test";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentPickedMaterialKey, type AgentPickedMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { roundOpening } from "../plugins/native/coding/src/round-opening.js";
import { saveRound } from "../plugins/native/coding/src/rounds.js";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";

// 62-4B-1a: what the person named with @ for a round is kept with the round (`replay.mentions`), so redoing it, or going on from where it
// stopped, takes the same picks again with the session's own, each read as it is then. A rerun of the round's check repeats a command,
// not the request, and takes none.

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
  assert.deepEqual(first.selectedMaterials, [named, picked]);
  assert.deepEqual([first.receipt.replay?.mentions, first.receipt.replay?.required_materials], [[named], [agentPickedMaterialKey(picked.ref)]]);
  saveRound(storage, ref, first.receipt);

  // A repeat with the ＋ pick sent again, and a continuation from where it stopped: both take the @ pick again, after the session's picks.
  assert.deepEqual((await open({ repeat_run_id: "r1", materials: [picked] })).selectedMaterials, [picked, named]);
  const onward = await open({ task: "接着做", continued_from: ref, continuation_line: "第 1 轮没有完成" });
  assert.deepEqual(onward.selectedMaterials, [named]);
  assert.deepEqual(onward.receipt.replay?.mentions, [named], "and keeps them for the round after");
  // Sent again with the round, it goes once.
  assert.deepEqual((await open({ repeat_run_id: "r1", materials: [picked, named] })).selectedMaterials, [picked, named]);
  // A rerun of the round's check takes none.
  const check = await open({ continued_from: ref, rerun_check: "call-1" });
  assert.deepEqual([check.selectedMaterials, check.receipt.replay?.mentions], [[], undefined]);
  // A repeat without the ＋ pick it needs is refused, as before.
  await assert.rejects(open({ repeat_run_id: "r1" }), { text_key: "coding.turn.redo-unavailable" });
});
