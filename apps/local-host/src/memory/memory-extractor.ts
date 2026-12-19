import { randomBytes } from "node:crypto";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentMemoryExtractionDraft, AgentMemoryExtractionRequest, AgentMemoryExtractor } from "@molis-ai/molis-work-contracts/services/agent-host";
import { reportedPromptTotal, reportedTokenTotal, type PrologueStructuredRequest } from "@molis-ai/molis-work-service-agent-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { sameText, sameWords } from "@molis-ai/molis-work-service-memory";
import { isDeepStrictEqual } from "node:util";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import { recordKeptMemoryReply } from "./memory-reply.js";
import { MEMORY_EXTRACT } from "../agent-definitions/system-prompts.js";
import { materialPrompt, promptRequest } from "../agent-definitions/instructions.js";
import { hostTextGeneration, type HostTextGeneration } from "../host-complete-text.js";
import { hostTextOrigin, mergeHostTextReceipts, observeHostTextUsage } from "../host-text-observation.js";

interface Draft {
  slot_id: string; text: string; applies_when?: { task: string };
  suggested_basis: "explicit" | "inferred";
  evidence: Array<{ source_id: string; quote: string }>;
}
/**
 * The shape of one draft: what it names and that it cites this round's sources. No length or count of the platform's own: the SDK, which
 * owns the suggestions, holds each draft to its limits and reports one it cannot take as its own visible item (decision 70, D-30).
 */
function draftSchema(input: AgentMemoryExtractionRequest, slotIds: string[]) {
  return { type: "object", properties: {
    slot_id: { type: "string", enum: slotIds },
    text: { type: "string", minLength: 1 },
    // Models often answer "no condition" with a blank task; it is read as no condition below rather than failing the batch (BL-1073).
    applies_when: { type: "object", properties: { task: { type: "string" } }, required: ["task"] },
    suggested_basis: { type: "string", enum: ["explicit", "inferred"] },
    evidence: { type: "array", minItems: 1, items: { type: "object",
      properties: { source_id: { type: "string", enum: input.sources.map((_, index) => `s${index}`) }, quote: { type: "string", minLength: 1 } },
      required: ["source_id", "quote"] } },
  }, required: ["slot_id", "text", "suggested_basis", "evidence"] } satisfies NonNullable<PrologueStructuredRequest["schema"]>;
}
// What the model is asked for: each draft's fields, named but not required, so one bad draft does not cost the others. Each draft is
// checked on its own against draftSchema below and one that fails is left out alone (113-6 §5.4).
const FORMATION_SCHEMA = { type: "object", properties: { drafts: { type: "array", items: { type: "object", properties: {
  slot_id: { type: "string" }, text: { type: "string" },
  applies_when: { type: "object", properties: { task: { type: "string" } } },
  suggested_basis: { type: "string", description: "explicit or inferred" },
  evidence: { type: "array", items: { type: "object", properties: { source_id: { type: "string" }, quote: { type: "string" } } } },
} } } }, required: ["drafts"] } satisfies PrologueStructuredRequest["schema"];

/** One registered Host generation for all fixed destinations. The SDK owns admission and candidate writes. */
export function memoryExtractor(homeDirectory: string, generation: () => HostTextGeneration | undefined = () => hostTextGeneration({ homeDirectory })): AgentMemoryExtractor {
  return { async extract(caller, input) {
    const generate = generation();
    if (!generate) throw new ActionError("actions.model_required", "No text model for memory extraction", { text_key: "common.error.model-required" });
    input.signal.throwIfAborted();
    // The model sees one short ID per destination and kind: the SDK slots behind it differ only in what the model cannot see,
    // so each draft that names it takes the next free one (BL-1073: listing every slot cost tokens on every formation).
    const slots = new Map<string, AgentMemoryExtractionRequest["slots"][number][]>();
    const memories = new Map(input.context?.existing.map((entry, index) => [entry.memory_id, `m${index}`]));
    const destinations = new Map<string, { scope: string; replacement?: string; task?: string; slots: Record<string, string> }>();
    for (const slot of input.slots) {
      const target = slot.replacement?.memory_id, task = slot.meta.applies_when?.task;
      if (target && !memories.has(target)) memories.set(target, `m${memories.size}`);
      const key = JSON.stringify([slot.scope, target ?? null, task ?? null]);
      const group = destinations.get(key) ?? { scope: slot.scope, ...(target ? { replacement: memories.get(target)! } : {}),
        ...(task === undefined ? {} : { task }), slots: {} };
      const id = group.slots[slot.meta.kind!] ??= `d${slots.size}`;
      slots.set(id, [...slots.get(id) ?? [], slot]); destinations.set(key, group);
    }
    const existing = input.context?.existing ?? [], pending = input.context?.pending ?? [];
    const data = fencedMaterials({ work_title: input.context?.work_title ?? null,
      sources: input.sources.map((source, index) => ({ id: `s${index}`, text: source.text })),
      ...(existing.length ? { existing: existing.map(({ memory_id, version: _version, ...entry }) => ({ id: memories.get(memory_id)!, ...entry })) } : {}),
      ...(pending.length ? { pending: pending.map(({ scope, kind, text, work_title }, index) =>
        ({ id: `p${index}`, scope, kind, text, ...(work_title === undefined ? {} : { work_title }) })) } : {}),
      destinations: [...destinations.values()],
    }, randomBytes(8).toString("hex"));
    // The Host checks again once the answer has arrived (its receipt comes first): from then on the recheck is told so, and a change
    // the person made meanwhile marks the suggestions for review instead of refusing an answer already paid for (decision 70).
    let arrived = false;
    const prompt = materialPrompt(homeDirectory, MEMORY_EXTRACT, data);
    const observe = observeHostTextUsage(homeDirectory, hostTextOrigin({ actor_id: caller.actor_id, project_id: caller.project_id }), MEMORY_EXTRACT.prompt_id);
    const result = await generate(prompt.user, promptRequest(prompt, {
      structured: { name: "memory_formation", schema: FORMATION_SCHEMA }, signal: input.signal,
      timeoutMs: "until-cancelled", maxOutputTokens: "model-window", beforeDispatch: () => input.before_dispatch(arrived),
      onReceipt: mergeHostTextReceipts(() => { arrived = true; }, observe),
    }));
    result.validateResult(); input.signal.throwIfAborted();
    if (result.structured === undefined) recordKeptMemoryReply(homeDirectory, caller, MEMORY_EXTRACT.prompt_id, result);
    const wellFormed = compileActionSchema(draftSchema(input, [...slots.keys()]));
    const drafts = ((result.structured as { drafts: unknown[] } | undefined)?.drafts ?? []).filter((draft): draft is Draft => wellFormed(draft));
    const sources = new Map(input.sources.map((source, index) => [`s${index}`, source]));
    const taken = new Map<string, number>();
    const slotFor = (id: string): string | undefined => {
      const index = taken.get(id) ?? 0, slot = slots.get(id)?.[index];
      if (!slot) return undefined;
      taken.set(id, index + 1); return slot.id;
    };
    const projected: AgentMemoryExtractionDraft[] = drafts.flatMap(draft => {
      const slot_id = slotFor(draft.slot_id);
      return slot_id ? [{ slot_id, text: draft.text,
        ...(draft.applies_when?.task.trim() ? { applies_when: { task: draft.applies_when.task } } : {}), suggested_basis: draft.suggested_basis,
        evidence: draft.evidence.map(evidence => {
          const source = sources.get(evidence.source_id)!;
          return { source: { event_id: source.event_id, version: source.version }, quote: evidence.quote };
        }) }] : [];
    }).filter(draft => {
      const slot = input.slots.find(slot => slot.id === draft.slot_id)!;
      if (input.context?.replaying || slot.replacement) return true;
      if (input.context?.existing.some(entry => entry.scope === slot.scope && sameWords(entry.text, draft.text))) return false;
      const applies = { ...slot.meta.applies_when, ...draft.applies_when };
      return !input.context?.pending.some(entry => entry.scope === slot.scope && entry.kind === slot.meta.kind
        && sameText(entry.text, draft.text) && isDeepStrictEqual(entry.applies ?? {}, applies)
        && entry.sources?.length && draft.evidence.every(evidence => entry.sources!.some(source =>
          source.event_id === evidence.source.event_id && source.version === evidence.source.version)));
    });
    // The SDK stops at the first proposal it cannot commit. A correction is refused there when the person changed its memory
    // meanwhile (they approve every replacement, D-18), so corrections go last and never take the new suggestions down with them.
    const replaces = (draft: AgentMemoryExtractionDraft) => input.slots.find(slot => slot.id === draft.slot_id)!.replacement ? 1 : 0;
    projected.sort((a, b) => replaces(a) - replaces(b));
    const outputTokens = reportedTokenTotal(result.usage, "output");
    // The SDK counts cached input inside input (it rejects cached > input). How a Provider reports input depends on its protocol,
    // so the whole prompt follows the Host's one rule for it; without that rule the input is left unknown rather than guessed.
    // Reporting an Anthropic-style uncached part alone made every cache-hit formation fail (BL-1073, 31 of 32 rejections).
    const inputTokens = result.prompt_includes_cache === undefined ? undefined : reportedPromptTotal(result.usage, result.prompt_includes_cache);
    const cacheKnown = inputTokens !== undefined && result.usage.every(usage => usage.cacheRead.source === "reported" && usage.cacheRead.tokens !== undefined);
    const cachedTokens = cacheKnown ? result.usage.reduce((sum, usage) => sum + usage.cacheRead.tokens!, 0) : undefined;
    return { drafts: projected, usage: { ...(inputTokens === undefined ? {} : { input_tokens: inputTokens }),
      ...(outputTokens === undefined ? {} : { output_tokens: outputTokens }),
      ...(cachedTokens === undefined ? {} : { cached_input_tokens: cachedTokens }) } };
  } };
}
