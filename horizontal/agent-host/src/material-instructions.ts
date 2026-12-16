import { MATERIALS_NOTICE, validMaterialNotices, type MaterialNotices, type PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import {
  AGENT_TEXT_MATERIAL_CHARS, AGENT_TEXT_MATERIAL_ID_CHARS, AGENT_INLINE_MATERIAL_TITLE_CHARS,
  agentTextMaterialContent, planTextMaterial, type AgentStartRequest, type AgentTextMaterial,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { promptErrors } from "@molis-ai/molis-work-contracts/services/prompts";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { AgentPromptResolver, AgentStartAuthority } from "./index.js";
import type { MaterialDispatch, MaterialSpan, SelectPrompt, promptDispatch } from "./model-dispatch.js";
import { agentErrors } from "./errors.js";

/** A selected prompt is data. Assemble it last to measure its escaped value without searching authored text. */
export function promptBody<T extends object>(header: T, body: string, use: PromptUse) {
  const value = Object.freeze({ ...header, body });
  const text = JSON.stringify(value);
  // The closing quote and brace are not part of the body.
  const span: MaterialSpan = { start: JSON.stringify({ ...header, body: "" }).length - 2, end: text.length - 2, use };
  return { value, text, span };
}

interface PromptRead {
  readonly notice: number;
  readonly span: MaterialSpan;
  assertCurrent(): void;
}

// Only a scoped Host read can mark its own result. A plugin returning identical JSON has no marker.
const reads = new WeakMap<object, PromptRead>();
const noticeWidth = JSON.stringify(MATERIALS_NOTICE.body).length - 2;
export function promptReadResult<T extends object>(header: T, body: string, use: PromptUse, assertCurrent: () => void) {
  const { value, span } = promptBody({ ...header, notice: MATERIALS_NOTICE.body }, body, use);
  reads.set(value, { notice: JSON.stringify({ ...header, notice: "" }).length - 2, span, assertCurrent });
  return value;
}

/** The read result may be delivered whole or page by page. A pointer alone selects nothing. */
export function promptReadDelivery(value: unknown, select?: SelectPrompt, dispatch?: MaterialDispatch) {
  const read = value && typeof value === "object" ? reads.get(value) : undefined;
  if (!read) return;
  const { notice, span, assertCurrent } = read;
  return { assertCurrent, include(start: number, end: number) {
    if (start >= end) return;
    if (start < notice + noticeWidth && end > notice) select?.(MATERIALS_NOTICE);
    dispatch?.replay([span], start, end);
  } };
}

/** Validate a supplied coordinate only. Do not search someone's text for evidence of a platform instruction. */
export function verifiedNotices(text: string, offsets: MaterialNotices["material_notice_offsets"]): readonly number[] {
  if (!validMaterialNotices(text, offsets)) throw agentErrors.capability_unavailable("Material notice offsets do not match the submitted text", { key: "common.error.invalid" });
  return offsets ?? [];
}

/** Keep attribution separate from the user channel. Splitting a long block changes coordinates,
 * never the original or the identity of its registered clauses. A null block denotes the task. */
export function materialInstructions(request: AgentStartRequest, authority: AgentStartAuthority, resolver: AgentPromptResolver | undefined,
  dispatch: ReturnType<typeof promptDispatch>): AgentTextMaterial[] {
  let notice: PromptUse | undefined;
  const noticeUse = () => {
    if (!resolver) throw agentErrors.capability_unavailable("Runtime has no prompt registry", { key: "common.error.invalid" });
    return notice ??= resolver.inForce(MATERIALS_NOTICE.owner_id, MATERIALS_NOTICE.prompt_id, MATERIALS_NOTICE).use;
  };
  const notices = verifiedNotices(request.task, request.material_notice_offsets);
  const source = authority.executor_task;
  if (source) {
    // Align by an authenticated, complete task, even when the executor prepends its own structured material.
    const starts = request.task === source.text ? [0] : notices.map(at => at - source.offset);
    const base = starts.find(at => at >= 0 && request.task.startsWith(source.text, at));
    if (base !== undefined) {
      for (const { start, end, use } of source.spans) dispatch.tagMaterial(null, base + start, base + end, use);
    }
  }
  for (const at of notices) {
    dispatch.tagMaterial(null, at, at + MATERIALS_NOTICE.body.length, noticeUse());
  }
  const materials = request.text_materials ?? [];
  const reserved = new Set(materials.map(item => item.material_id));
  if (reserved.size !== materials.length) throw agentErrors.capability_unavailable("Duplicate text material selection", { key: "workbench.agent-host.error.materials-duplicate" });
  if (authority.prompt_materials?.length) {
    const supplied = new Map(materials.map(item => [item.material_id, item]));
    for (const { material_id, start, end, use } of authority.prompt_materials) {
      const item = supplied.get(material_id);
      if (!item || item.instruction_prompt_id || start < 0 || start >= end || end > item.text.length) {
        throw agentErrors.capability_unavailable("Character material does not match this run", { key: "common.error.invalid" });
      }
      dispatch.tagMaterial(material_id, start, end, use);
    }
  }
  return materials.flatMap(material => {
    const { instruction_prompt_id, material_notice_offsets, ...plain } = material;
    const offsets = verifiedNotices(plain.text, material_notice_offsets);
    let parts = [plain], prefix = 0;
    if (instruction_prompt_id) {
      if (!resolver) throw agentErrors.capability_unavailable("Runtime has no prompt registry", { key: "common.error.invalid" });
      const declared = authority.prompts?.find(prompt => prompt.prompt_id === instruction_prompt_id && prompt.kind === "instruction");
      if (!declared) throw promptErrors.not_found("Material instruction prompt is not registered", { key: "common.error.not-found" }, { key: `${request.plugin_id}/${instruction_prompt_id}` });
      const resolved = resolver.inForce(request.plugin_id, instruction_prompt_id, declared);
      parts = instructionMaterials(plain, resolved.body, reserved);
      let remaining = resolved.body.length;
      for (const part of parts) {
        if (remaining <= 0) break;
        dispatch.tagMaterial(part.material_id, 0, Math.min(remaining, part.text.length), resolved.use);
        remaining -= part.text.length;
      }
      prefix = resolved.body.length + 2;
    }
    // Walk sorted, non-overlapping spans once, including a notice straddling two complete-character parts.
    let index = 0, base = -prefix;
    for (const part of parts) {
      const limit = base + part.text.length;
      while (index < offsets.length && offsets[index]! < limit) {
        const start = offsets[index]!, end = start + MATERIALS_NOTICE.body.length;
        dispatch.tagMaterial(part.material_id, Math.max(0, start - base), Math.min(end, limit) - base, noticeUse());
        if (end > limit) break;
        index++;
      }
      base = limit;
    }
    return parts;
  });
}

/**
 * A material with a registered instruction prompt, as the runtime takes it: the prompt as the person left it (Settings ›
 * prompts) ahead of the material's own text, both whole (decision 91). The material keeps its own title: nothing of the
 * prompt is lifted into it. When they do not fit one material (`AGENT_TEXT_MATERIAL_CHARS`, the header
 * `agentTextMaterialContent` writes included) they go as several, in order, cut only between whole characters, so the
 * model reads them in parts; the parts joined are the text exactly.
 */
function instructionMaterials(material: AgentTextMaterial, body: string, reserved: ReadonlySet<string>): AgentTextMaterial[] {
  const text = material.text || material.read_by_range ? body + "\n\n" + material.text : body;
  const whole = { ...material, text };
  if (material.read_by_range) return [whole];
  // Data may already be at the protocol's title or id limit. A generated label must neither invalidate
  // a legal original nor take another source's identity. The adapter still enforces reader availability.
  if (material.title.length > AGENT_INLINE_MATERIAL_TITLE_CHARS) return [planTextMaterial(whole)];
  const room = (labelled: AgentTextMaterial) => AGENT_TEXT_MATERIAL_CHARS - agentTextMaterialContent({ ...labelled, text: "" }).length;
  if (text.length <= room(material)) return [whole];
  // The header grows with the part count; the last part's label is the longest, so every part fits once it does.
  for (let count = 2; ;) {
    const label = (index: number): AgentTextMaterial => ({ ...material, material_id: `${material.material_id}.${index}`, title: `${material.title} (${index}/${count})` });
    const longest = label(count);
    if (longest.material_id.length > AGENT_TEXT_MATERIAL_ID_CHARS || longest.title.length > AGENT_INLINE_MATERIAL_TITLE_CHARS)
      return [planTextMaterial(whole)];
    const parts = wholeCharacterParts(text, room(longest));
    if (parts.length === count) {
      const labelled = parts.map((part, index) => ({ ...label(index + 1), text: part }));
      return labelled.some(part => reserved.has(part.material_id)) ? [planTextMaterial(whole)] : labelled;
    }
    count = parts.length;
  }
}

/** `text` in parts of at most `size` UTF-16 units (`size` at least 2), a character never split across two; joined in order they are `text`. */
function wholeCharacterParts(text: string, size: number): string[] {
  const parts: string[] = [];
  for (let at = 0; at < text.length;) {
    const part = cutHead(text.slice(at, at + size + 1), size);
    parts.push(part);
    at += part.length;
  }
  return parts;
}
