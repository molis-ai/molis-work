import { randomBytes, randomUUID } from "node:crypto";
import { ActionError, findSubjectReader, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentMemoryExtractionRequest, AgentMemoryExtractor } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryUpkeepReport } from "@molis-ai/molis-work-contracts/services/memory";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import {
  reportedPromptTotal, reportedTokenTotal,
  type PrologueNodeAdapterOptions, type PrologueStructuredRequest, type PrologueTextResult,
} from "@molis-ai/molis-work-service-agent-host";
import {
  memoryObjectKey, memoryUpkeepSlots, parseMemoryTidyPairs, prepareMemoryExtraction, projectMemoryExtractionDrafts,
  queueMemoryUpkeep, readerOutcome, runMemoryUpkeepTask,
  switchesOf, type MemoryCaller, type MemoryExtractionModelDraft, type MemoryService,
} from "@molis-ai/molis-work-service-memory";
import { rankTextCandidates } from "@molis-ai/molis-work-storage";
import { materialPrompt, promptRequest } from "../agent-definitions/instructions.js";
import { MEMORY_EXTRACT, MEMORY_RECALL, MEMORY_TIDY } from "../agent-definitions/system-prompts.js";
import { hostTextGeneration, hostTextOrigin, mergeHostTextReceipts, observeHostTextUsage, type HostTextGeneration } from "@molis-ai/molis-work-service-models";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "../local-web-actions.js";
import { createHostObservation } from "../observation-host.js";
import { liveObservation } from "../observation-live.js";
import type { HostPersonEntry } from "../project-host-ports.js";

export { memoryObjectKey, memoryUpkeepSlots, queueMemoryUpkeep, readerOutcome, runMemoryUpkeepTask };

/** A background memory call has no draft form. Its paid reply belongs to the run's work record. */
function recordKeptMemoryReply(home: string, caller: { actor_id: string; project_id: string | null }, promptId: string,
  result: PrologueTextResult): void {
  const running = liveObservation(home);
  const observation = running ?? createHostObservation(home);
  try {
    observation.sink("agent").bind({ kind: "background", entry: "background", actor_id: caller.actor_id, project_id: caller.project_id }).record({
      fact: "agent.reply", outcome: "no_action", stage: result.kept ?? "structure_invalid",
      work: { run_id: result.run_ref.id }, detail: { prompt_id: promptId },
      evidence: [{ role: "reply", ref: { kind: "content", media_type: "text/plain", text: result.value } }],
    });
  } finally {
    if (!running) observation.close();
  }
}

// --- Memory extraction model ---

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
    card: { type: "string" },
    until: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, check_first: { type: "boolean" },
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
  suggested_basis: { type: "string", description: "explicit or inferred" }, card: { type: "string", description: "id from cards, or omitted" },
  until: { type: "string", description: "YYYY-MM-DD, the last day it holds, or omitted" }, check_first: { type: "boolean", description: "true when it may have changed by the time it is used" },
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
    const { slots, payload } = prepareMemoryExtraction(input);
    const data = fencedMaterials(payload, randomBytes(8).toString("hex"));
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
    // "None" is often written as null or a blank: the field is then not there, and the draft stands.
    const said = (draft: unknown) => draft && typeof draft === "object" ? Object.fromEntries(Object.entries(draft).filter(([, value]) => value !== null && value !== "")) : draft;
    const drafts = ((result.structured as { drafts: unknown[] } | undefined)?.drafts ?? []).map(said).filter((draft): draft is MemoryExtractionModelDraft => wellFormed(draft));
    const projected = projectMemoryExtractionDrafts(input, slots, drafts);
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

// --- Memory recall selection model ---

type Selection = NonNullable<NonNullable<PrologueNodeAdapterOptions["memory"]>["selection"]>;

/** The best matches, in order; what the model reads stays as much as it was. */
const MODEL_CANDIDATES = 100;

/** A round uses its own model selection and dispatch grant. The model can only choose among local index matches. */
export function modelMemorySelection(home: string, generation = hostTextGeneration): Selection {
  return { algorithm: "molis-full-text-model", rank: rankTextCandidates, async select(input) {
    const generate = generation({ homeDirectory: home, selection: input.model });
    if (!generate) throw new ActionError("actions.model_required", "No text model for memory selection", { text_key: "common.error.model-required" });
    const candidates = input.candidates.slice(0, MODEL_CANDIDATES);
    const data = fencedMaterials({ task: input.query, candidates }, randomUUID());
    const prompt = materialPrompt(home, MEMORY_RECALL, data);
    const onReceipt = observeHostTextUsage(home, hostTextOrigin({ actor_id: input.caller.actor_id, project_id: input.caller.project_id }), MEMORY_RECALL.prompt_id);
    const result = await generate(prompt.user, promptRequest(prompt, { signal: input.signal, beforeDispatch: input.beforeDispatch, assertDispatchCurrent: input.assertCurrent,
      maxOutputTokens: "model-window", keepPartialOnCancel: true, ...(onReceipt ? { onReceipt } : {}), structured: { name: "memory_selection", schema: {
        type: "object", additionalProperties: false, properties: { positions: { type: "array", items: { type: "integer" } } }, required: ["positions"],
      } } }));
    result.validateResult();
    const allowed = new Set(candidates.map(candidate => candidate.position));
    const positions = (result.structured as { positions: number[] } | undefined)?.positions ?? [];
    if (!result.structured || result.kept || input.signal.aborted || positions.some(position => !allowed.has(position))) {
      recordKeptMemoryReply(home, input.caller, MEMORY_RECALL.prompt_id, result);
    }
    const outputTokens = reportedTokenTotal(result.usage, "output");
    const inputTokens = result.prompt_includes_cache === undefined ? undefined : reportedPromptTotal(result.usage, result.prompt_includes_cache);
    return { positions: [...new Set(positions.filter(position => allowed.has(position)))], usage: {
      ...(inputTokens === undefined ? {} : { inputTokens }), ...(outputTokens === undefined ? {} : { outputTokens }) } };
  } };
}

// --- Memory upkeep & object title resolution ---

// What the model is asked for: the pairs' fields, named but not required; each pair is checked on its own below and one that is not
// a pair is left out alone.
const PAIRS_SCHEMA = {
  type: "object",
  properties: { duplicates: { type: "array", items: { type: "array", items: { type: "string" } } },
    conflicts: { type: "array", items: { type: "object", properties: { a: { type: "string" }, b: { type: "string" }, why: { type: "string" } } } } },
  required: ["duplicates", "conflicts"],
} satisfies PrologueStructuredRequest["schema"];

/**
 * One upkeep pass (specs/archive/memory-system §6.4): the memory service's deterministic rules, with the model only asked for
 * possible duplicates and contradictions (they go to the person), and each memory's object checked through its own
 * plugin's reader — never a plugin's store.
 */
export async function runUpkeep(service: MemoryService, input: { homeDirectory: string; localHost: HostPersonEntry; caller: MemoryCaller;
  generate?: HostTextGeneration | undefined; signal?: AbortSignal; beforeDispatch?: () => void | Promise<void> }): Promise<MemoryUpkeepReport> {
  const signal = input.signal ?? input.caller.signal;
  const caller = signal && input.caller.signal !== signal ? { ...input.caller, signal } : input.caller;
  const generate = "generate" in input ? input.generate : hostTextGeneration({ homeDirectory: input.homeDirectory });
  // One upkeep pass checks many objects; the reads of one project share that project's person context (N42), and every read
  // still re-checks the person's grants through the same caller.
  const contextFor = upkeepContexts(input.localHost);
  return service.upkeep(caller, {
    onUnfinished: error => hostLog.warn("memory", "deletion_unfinished", error),
    onFailed: error => hostLog.warn("memory", "upkeep_incomplete", error),
    ...(generate ? { tidy: async (entries, spaces) => {
      // Counted for the one project they are used in; what is used in several, everywhere or in the personal space belongs to none.
      const project_id = spaces.length === 1 ? switchesOf(spaces[0]!).project_id : null;
      signal?.throwIfAborted();
      await input.beforeDispatch?.();
      signal?.throwIfAborted();
      const prompt = materialPrompt(input.homeDirectory, MEMORY_TIDY, fencedMaterials({ memories: entries }, randomBytes(8).toString("hex")));
      const onReceipt = observeHostTextUsage(input.homeDirectory, hostTextOrigin({ actor_id: caller.actor_id, project_id }), MEMORY_TIDY.prompt_id);
      const result = await generate(prompt.user, promptRequest(prompt, {
        structured: { name: "memory_pairs", schema: PAIRS_SCHEMA }, maxOutputTokens: "model-window",
        ...(signal ? { signal } : {}),
        ...(input.beforeDispatch ? { beforeDispatch: input.beforeDispatch } : {}),
        ...(onReceipt ? { onReceipt } : {}),
      }));
      signal?.throwIfAborted();
      await input.beforeDispatch?.();
      signal?.throwIfAborted();
      result.validateResult();
      const parsed = parseMemoryTidyPairs(result.structured);
      if (!parsed) {
        recordKeptMemoryReply(input.homeDirectory, { actor_id: caller.actor_id, project_id }, MEMORY_TIDY.prompt_id, result);
        return null;
      }
      return parsed;
    } } : {}),
    objectState: ref => objectState(input.localHost, ref, contextFor, signal),
  });
}

const memoryContext = (host: HostPersonEntry, reference: LocalHostProjectReference | undefined) => localWebActionContext(host, reference, LOCAL_OWNER_PERMISSIONS);

/** The person's context in each project (the Home's own under one key), prepared on first use and kept for one upkeep pass. */
function upkeepContexts(host: HostPersonEntry): (reference: LocalHostProjectReference | undefined) => Promise<ActionCallContext> {
  const pending = new Map<string, Promise<ActionCallContext>>();
  return reference => {
    const key = reference?.project_id ?? "";
    let context = pending.get(key);
    if (!context) {
      context = memoryContext(host, reference);
      pending.set(key, context);
      context.catch(() => { if (pending.get(key) === context) pending.delete(key); });
    }
    return context;
  };
}

/**
 * The names of the objects memories are limited to, read through their owners' readers: each object's kind's one reader in this
 * directory, and only when that reader's plugin is the plugin the memory names (batch 44 C3; no plugin is named here). Unreadable
 * ones are left out. A caller that already holds this request's person context passes it, so one request prepares one (N42).
 */
export async function objectTitles(localHost: HostPersonEntry, reference: LocalHostProjectReference | undefined,
  objects: readonly { plugin_id: string; kind: string; id: string }[], existing?: ActionCallContext): Promise<Record<string, { title: string; owner: string }>> {
  const unique = [...new Map(objects.map(object => [memoryObjectKey(object), object])).values()];
  if (!unique.length) return {};
  const client = reference ? localHost.actionClient(reference) : localHost.homeActionClient();
  const context = existing ?? await memoryContext(localHost, reference);
  const views: readonly ActionView[] = await Promise.resolve(client.discover(context)).catch(() => []);
  const out: Record<string, { title: string; owner: string }> = {};
  for (const object of unique) {
    const reader = findSubjectReader(views, object.kind, { plugin_id: object.plugin_id });
    if (reader.found !== "one") continue;
    const read = await Promise.resolve(client.invoke(context, { capability_id: reader.view.capability_id, provider_id: reader.view.provider.provider_id },
      { subject_id: object.id })).catch(() => null) as { title?: unknown } | null;
    if (read && typeof read.title === "string" && read.title.trim()) out[memoryObjectKey(object)] = { title: read.title.trim(), owner: reader.view.provider.title };
  }
  return out;
}

/** Whether an object a memory rests on can still be read, asked of its own plugin's reader; unknown when that cannot be told. */
async function objectState(localHost: HostPersonEntry, ref: { kind: string; id: string; project_id: string | null },
  contextFor: (reference: LocalHostProjectReference | undefined) => Promise<ActionCallContext>, signal?: AbortSignal): Promise<"ok" | "missing" | "unknown"> {
  signal?.throwIfAborted();
  const reference = ref.project_id ? localHost.projects().find(row => row.project_id === ref.project_id && row.state !== "closing") : undefined;
  if (ref.project_id && !reference) return "unknown";
  const client = reference ? localHost.actionClient(reference) : localHost.homeActionClient();
  const context = await contextFor(reference);
  signal?.throwIfAborted();
  const views: readonly ActionView[] = await Promise.resolve(client.discover(context)).catch(() => []);
  signal?.throwIfAborted();
  const reader = findSubjectReader(views, ref.kind);
  if (reader.found !== "one" && reader.found !== "ambiguous") return "unknown";
  const candidates = reader.found === "one" ? [reader.view] : reader.views;
  let allMissing = true;
  for (const view of candidates) {
    signal?.throwIfAborted();
    try {
      await client.invoke(context, { capability_id: view.capability_id, provider_id: view.provider.provider_id }, { subject_id: ref.id });
      return "ok";
    } catch (error) {
      if (signal?.aborted) throw error;
      if (readerOutcome(String((error as { code?: string }).code ?? "")) !== "missing") allMissing = false;
    }
  }
  return allMissing ? "missing" : "unknown";
}
