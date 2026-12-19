import assert from "node:assert/strict";
import test from "node:test";
import type { AgentTurnView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { spokenTurns } from "../apps/local-host/src/assistant/assistant-service.js";

const turn = (kind: AgentTurnView["kind"], text: string): AgentTurnView => ({ kind, text, turn_id: crypto.randomUUID(), at: null });

test("CUI-16: history metadata inside a verbatim reply, including a whole message, belongs to its author", () => {
  const turns = [
    turn("user", "[retained assistant run:x] 用户自己这样写也照样保留"),
    turn("assistant", "[retained assistant run:k-9unce]\n我先把两个能力的准确标识查一下。"),
    turn("assistant", "[retained assistant run:k-9unce]"),
    turn("assistant", " [historical assistant run:a1] [retained assistant]\n两个按钮已经准备好。"),
    turn("assistant", "正文里提到 [retained assistant] 不算开头，照样保留。"),
    turn("assistant", "[retained earnings] 今年的留存收益"),
    turn("assistant", "[historical data]\n2025 年每月到访"),
    turn("assistant", "[retained assistant](https://example.org/reference)"),
    turn("assistant", "[historical assistant run:example] is a protocol example."),
    turn("assistant", "[retained assistant run:demo]\n[historical data]\n2025 年每月到访"),
  ];
  const originals = structuredClone(turns);
  assert.deepEqual(spokenTurns(turns, {}, turns[0]!.text), originals);
  assert.deepEqual(turns, originals);
});

test("CUI-16: only the empty self-update covered by the host opening is redundant", () => {
  const envelope = turn("user", "event envelope");
  const self = { ...turn("notice", ""), self_update: true as const, notice: "peer-update" as const };
  const other = { ...turn("notice", ""), notice: "peer-update" as const };
  const report = { ...turn("notice", "已核对一份"), report_for: "a" };
  const reply = turn("assistant", "[retained assistant]");
  const turns = [envelope, self, other, report, reply];
  const originals = structuredClone(turns);
  const opening = "收到子任务的更新";
  assert.deepEqual(spokenTurns(turns, { opening: { kind: "subtask-update" } }, opening),
    [{ ...envelope, text: opening }, other, report, reply]);
  assert.deepEqual(spokenTurns(turns, {}, envelope.text), originals);
  assert.deepEqual(turns, originals);
});

// Decision 97: a recovered round and held-back history are Host notices with facts; the Assistant words them when it draws the turn,
// so it keeps them, while the repeat and reminder notices it does not word yet stay out.
test("the Assistant keeps the Host's recovery and held-back history notices, and still leaves out notices it does not word", () => {
  const recovered: AgentTurnView = { ...turn("notice", ""), notice: "recovered", recovered: { operations: [{ summary: "edit a.ts", outcome: "unknown" }] } };
  const history: AgentTurnView = { ...turn("notice", ""), notice: "history-omitted", history: { omitted: 2 } };
  const repeat: AgentTurnView = { ...turn("notice", ""), notice: "repeat", repeat: { kind: "repeated-calls", count: 3 } };
  const opening = turn("user", "task");
  assert.deepEqual(spokenTurns([opening, recovered, repeat, history], {}, opening.text), [opening, recovered, history]);
});
