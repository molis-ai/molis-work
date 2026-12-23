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

/**
 * One pick as a round reads it, alone or after the SDK's own header line: the notice and one fenced JSON line holding the pick's
 * header and its text as `lines`, one string per line feed. Returns the header's fields, less `source`, with the text the lines join to.
 */
export function pickEnvelope(material: string, source: string) {
  const { lines, ...header } = requestEnvelope(material, source) as Record<string, unknown>;
  assert.ok(Array.isArray(lines) && lines.length > 0 && lines.every(line => typeof line === "string" && !line.includes("\n")), "a pick's text is one string per line");
  const { source: _source, ...fields } = header;
  return { ...fields, text: (lines as string[]).join("\n") } as ReturnType<typeof JSON.parse>;
}
