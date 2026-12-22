import assert from "node:assert/strict";
import test from "node:test";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { verifiedAnswer } from "@molis-ai/molis-work-service-agent-host";

const refused = new Error("unsupported");
const text = { pending_id: "q", pending_revision: 1, kind: "text", prompt: "?", options: [], allows_free_text: true, answerable: true } as unknown as AgentPendingQuestion;
const answer = (source: string, fact: string) => verifiedAnswer(text, [fact], [{ key: "brief", text: source }], () => refused);

test("an agent may quote the source, never a slice of another number in it", () => {
  for (const [source, fact] of [["含运 1,250 元", "1,250"], ["共 250 件，另有 1,250 件", "250"], ["第 3-5 天", "5"], ["甲乙两地", "乙"], ["版本 5.2。", "5.2"], ["在 2026 年", "2026"]] as const)
    assert.deepEqual(answer(source, fact).basis, ["brief"], `${fact} in ${source}`);
  for (const [source, fact] of [["含运 1,250 元", "250"], ["含运 1250 元", "125"], ["温度 -5 度", "5"], ["版本 5.2", "5"], ["版本 5.2", "2"], ["甲乙两地", "丙"], ["甲", " "]] as const)
    assert.throws(() => answer(source, fact), refused, `${fact} in ${source}`);
});
