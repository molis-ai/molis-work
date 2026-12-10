import { randomUUID } from "node:crypto";
import { RUN_MATERIAL_BYTES, type AgentOnDemandTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { SessionSuggestGroupMaterial, SessionSuggestInput, SessionSuggestProjectMaterial } from "./ports.js";

// R8 external model-context budget: UTF-16 units in the serialized groups and project catalog of one attribution request.
export const SUGGEST_INPUT_BUDGET_CHARS = 160_000;

function material(title: string, text: string): AgentOnDemandTextMaterial {
  return { material_id: `material:${randomUUID()}`, title, text, delivery: "on-demand" };
}

type CatalogRef = NonNullable<SessionSuggestInput["project_catalog"]>;
type Batch = { input: SessionSuggestInput; refs: number[] };

/** Reserve space for short references, then use the remaining space for whole strings in opening order. */
function prepareGroup(source: SessionSuggestGroupMaterial, projects: SessionSuggestProjectMaterial[], catalog: AgentOnDemandTextMaterial) {
  const candidates = new Map<string, { material: AgentOnDemandTextMaterial; occurrences: number }>();
  function reserve(value: string, title: string): string {
    let candidate = candidates.get(value);
    if (!candidate) {
      const attachment = material(title, value);
      if (value.length <= attachment.material_id.length && JSON.stringify(value).length <= JSON.stringify(attachment.material_id).length) return value;
      candidate = { material: attachment, occurrences: 0 };
      candidates.set(value, candidate);
    }
    candidate.occurrences++;
    return candidate.material.material_id;
  }
  const group = {
    ref: 0, tools: source.tools,
    opening: source.opening.map(text => reserve(text, "Opening message")),
    titles: source.titles.map(text => reserve(text, "Session title")),
    directory: source.directory === null ? null : reserve(source.directory, "Session directory"),
  };
  let catalogRef: CatalogRef | undefined;
  if (catalog.text.length > SUGGEST_INPUT_BUDGET_CHARS || JSON.stringify({ groups: [group], projects }).length > SUGGEST_INPUT_BUDGET_CHARS) {
    catalogRef = { material_id: catalog.material_id, count: projects.length };
  }
  let remaining = SUGGEST_INPUT_BUDGET_CHARS - JSON.stringify({ groups: [group], projects: catalogRef ?? projects }).length;
  let bytes = 0;
  for (const [value, candidate] of candidates) {
    const refSize = JSON.stringify(candidate.material.material_id).length;
    // Even unescaped this message would not fit. Avoid constructing a second, potentially enormous JSON string.
    const extra = value.length <= remaining + refSize ? (JSON.stringify(value).length - refSize) * candidate.occurrences : Infinity;
    if (extra <= remaining) {
      remaining -= extra;
      candidates.delete(value);
      continue;
    }
    const size = Buffer.byteLength(value);
    if (size > RUN_MATERIAL_BYTES.item) return undefined;
    bytes += Math.max(RUN_MATERIAL_BYTES.minimumPerResource, size);
  }
  const deliver = (value: string) => candidates.get(value)?.material.material_id ?? value;
  return {
    group: { ...group, opening: source.opening.map(deliver), titles: source.titles.map(deliver), directory: source.directory === null ? null : deliver(source.directory) },
    materials: Array.from(candidates.values(), item => item.material), bytes, catalogRef,
  };
}

/** Keep only the in-flight batch and next group in memory. Number refs locally for dispatch and map results back to the caller. */
export async function* suggestBatches(groups: AsyncIterable<SessionSuggestGroupMaterial>, projects: SessionSuggestProjectMaterial[]): AsyncGenerator<Batch | { tooLarge: number }> {
  const catalog = material("Candidate projects (JSON)", JSON.stringify(projects));
  const catalogSize = Buffer.byteLength(catalog.text);
  let batch: Batch | undefined;
  let bytes = 0;
  for await (const source of groups) {
    const packed = prepareGroup(source, projects, catalog);
    const catalogBytes = packed?.catalogRef ? Math.max(RUN_MATERIAL_BYTES.minimumPerResource, catalogSize) : 0;
    if (!packed || (packed.catalogRef && catalogSize > RUN_MATERIAL_BYTES.item) || catalogBytes + packed.bytes > RUN_MATERIAL_BYTES.batch) {
      yield { tooLarge: source.ref };
      continue;
    }
    const { group, catalogRef } = packed;
    if (batch && (Boolean(batch.input.project_catalog) !== Boolean(catalogRef) || bytes + packed.bytes > RUN_MATERIAL_BYTES.batch ||
        JSON.stringify({ groups: [...batch.input.groups, { ...group, ref: batch.refs.length }], projects: catalogRef ?? projects }).length > SUGGEST_INPUT_BUDGET_CHARS)) {
      yield batch;
      batch = undefined;
    }
    if (!batch) {
      batch = { refs: [], input: { groups: [], projects: catalogRef ? [] : projects,
        ...(catalogRef ? { project_catalog: catalogRef, text_materials: [catalog] } : {}) } };
      bytes = catalogBytes;
    }
    batch.input.groups.push({ ...group, ref: batch.refs.length });
    batch.refs.push(source.ref);
    if (packed.materials.length) (batch.input.text_materials ??= []).push(...packed.materials);
    bytes += packed.bytes;
  }
  if (batch) yield batch;
}
