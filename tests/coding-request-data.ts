import assert from "node:assert/strict";
import { UNTRUSTED_MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";

/** Read one framed SDK request in a test, independently of the plugin that produced it. */
export function requestEnvelope(task: string, source: string) {
  const start = task.lastIndexOf("\n" + UNTRUSTED_MATERIALS_NOTICE + "\n") + 1;
  const suffix = task.slice(start);
  const frame = extractFencedMaterials(suffix);
  assert.ok(frame, "untrusted material must have a notice and a matching fence");
  assert.equal(frame.block, suffix, "nothing escapes the material");
  const row = frame.data;
  assert.ok(row && typeof row === "object" && "source" in row);
  assert.equal(row.source, source);
  return row;
}

export function requestData(task: string, source: string) {
  const row = requestEnvelope(task, source);
  assert.ok("data" in row);
  return row.data as ReturnType<typeof JSON.parse>;
}
