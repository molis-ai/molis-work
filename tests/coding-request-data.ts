import assert from "node:assert/strict";
import { UNTRUSTED_MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** Read one framed SDK request in a test, independently of the plugin that produced it. */
export function requestEnvelope(task: string, source: string) {
  const lines = task.split("\n");
  const start = lines.lastIndexOf(UNTRUSTED_MATERIALS_NOTICE);
  assert.ok(start >= 0, "untrusted material must be marked");
  const boundary = lines[start + 1]!;
  assert.ok(boundary.startsWith("BEGIN_") && boundary.length > 6);
  assert.equal(lines[start + 3], "END_" + boundary.slice(6));
  assert.equal(lines.length, start + 4, "nothing escapes the material");
  const row = JSON.parse(lines[start + 2]!);
  assert.equal(row.source, source);
  return row;
}

export function requestData(task: string, source: string) {
  return requestEnvelope(task, source).data;
}
