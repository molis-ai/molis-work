import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { introductionNotes } from "../assistant/assistant-introduction.js";
import { ABOUT_YOU_CARD } from "./memory-cards.js";
import { actionReferenceOf, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { randomBytes } from "node:crypto";
import { ActionError, findSubjectReader, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { fencedMaterials, type OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentMemoryCaller, AgentMemoryExtractionRequest, AgentMemoryExtractor } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryUpkeepReport } from "@molis-ai/molis-work-contracts/services/memory";
import { homeBinding, hostLog } from "@molis-ai/molis-work-host-base";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import {
  reportedPromptTotal, reportedTokenTotal,
  type PrologueStructuredRequest, type PrologueTextResult,
} from "@molis-ai/molis-work-service-agent-host";
import {
  memoryObjectKey, memoryUpkeepSlots, parseMemoryTidyPairs, prepareMemoryExtraction, projectMemoryExtractionDrafts,
  prepareMatterAccounts, projectMatterAccounts, queueMemoryUpkeep, readerOutcome, runMemoryUpkeepTask,
  switchesOf, type MatterModelAccount, type PatternsTold, type HabitTold, type AssistantMemorySourcePort, type MemoryCaller, type MemoryExtractionModelDraft, type MemoryService,
} from "@molis-ai/molis-work-service-memory";
import { materialPrompt, promptRequest } from "../agent-definitions/instructions.js";
import { MEMORY_EXTRACT, MEMORY_LAYOUTS, MEMORY_MATTER, MEMORY_PATTERNS, MEMORY_RENAMES, MEMORY_TIDY } from "../agent-definitions/system-prompts.js";
import { hostTextGeneration, hostTextOrigin, type HostTextGeneration } from "@molis-ai/molis-work-service-models";
import { localOwnerContext } from "../local-web-actions.js";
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
  until: { type: "string", description: "YYYY-MM-DD, the last day it holds, in every draft that holds only for a while; otherwise omitted" }, check_first: { type: "boolean", description: "true when it may have changed by the time it is used" },
  evidence: { type: "array", description: "in every draft: the source and the words copied from it; a draft without it is thrown away", items: { type: "object", properties: { source_id: { type: "string" }, quote: { type: "string" } } } },
} } } }, required: ["drafts"] } satisfies PrologueStructuredRequest["schema"];

/** The same for the account of a matter: each is checked on its own below, and one that is not of this shape is left out alone. */
const MATTERS_SCHEMA = { type: "object", properties: { accounts: { type: "array", items: { type: "object", properties: {
  of: { type: "string", description: "id from accounts or noted that it takes the place of, or omitted" },
  paragraphs: { type: "array", items: { type: "object", properties: { text: { type: "string" }, quotes: { type: "array", items: { type: "object", properties: { message_id: { type: "string" }, quote: { type: "string" } } } } } } },
  ended: { type: "string", description: "message_id in which the person said how it ended" },
  card: { type: "string", description: "id from cards, or omitted" }, check_first: { type: "boolean", description: "true when it may have changed by the time it is used" },
} } } }, required: ["accounts"] } satisfies PrologueStructuredRequest["schema"];
const matterFormed = compileActionSchema({ type: "object", properties: {
  of: { type: "string" }, ended: { type: "string", minLength: 1 }, card: { type: "string" }, check_first: { type: "boolean" },
  paragraphs: { type: "array", minItems: 1, items: { type: "object", properties: { text: { type: "string", minLength: 1 },
    quotes: { type: "array", minItems: 1, items: { type: "object", properties: { message_id: { type: "string", minLength: 1 }, quote: { type: "string", minLength: 1 } }, required: ["message_id", "quote"] } } }, required: ["text", "quotes"] } },
}, required: ["paragraphs", "ended"] } satisfies NonNullable<PrologueStructuredRequest["schema"]>);

/** "None" is often written as null or a blank: the field is then not there, and the rest stands. */
const saidOf = (one: unknown) => one && typeof one === "object" ? Object.fromEntries(Object.entries(one).filter(([, value]) => value !== null && value !== "")) : one;

/** No answer at all, or none that can be read: the question failed, and is asked again as any other that did. Taken for "nothing to keep", what the person said would be lost. */
const unread = () => new ActionError("plugin.model_failed", "None of the drafts had the shape that was asked for", { text_key: "common.error.model-failed" });
/** Those of the right shape. One that has neither its words nor what they rest on (`says`) is how some models write "none". How many others were not, and which field was at fault, is written in the log, never their words. */
function shaped<T>(all: readonly unknown[], says: readonly string[], fits: ReturnType<typeof compileActionSchema>): T[] {
  const told = all.map(saidOf).filter(one => isRecord(one) && says.some(field => { const said = one[field]; return Array.isArray(said) ? said.length > 0 : said !== undefined; }));
  const faults: string[] = [], kept = told.filter((one): one is T => { const right = fits(one) === true; if (!right) faults.push(`${fits.errors?.[0]?.instancePath ?? ""} ${fits.errors?.[0]?.keyword ?? ""}`.trim()); return right; });
  if (faults.length) hostLog.warn("memory", "drafts_left_out", undefined, { count: faults.length, faults: faults.slice(0, 3).join(", ") });
  if (faults.length && !kept.length) throw unread();
  return kept;
}

/** What each of the two is asked, shown and taken for: what one round brought, and what took several (`app-scheduled`). */
function extractionOf(input: AgentMemoryExtractionRequest) {
  if (input.trigger === "app-scheduled") return { structured: { name: "memory_matters", schema: MATTERS_SCHEMA }, payload: prepareMatterAccounts(input),
    drafts: (structured: unknown) => projectMatterAccounts(input, shaped<MatterModelAccount>((structured as { accounts: unknown[] } | undefined)?.accounts ?? [], ["paragraphs", "ended"], matterFormed)) };
  // The model sees one short ID per destination and kind: the SDK slots behind it differ only in what the model cannot see,
  // so each draft that names it takes the next free one (BL-1073: listing every slot cost tokens on every formation).
  const { slots, payload } = prepareMemoryExtraction(input), wellFormed = compileActionSchema(draftSchema(input, [...slots.keys()]));
  return { structured: { name: "memory_formation", schema: FORMATION_SCHEMA }, payload,
    drafts: (structured: unknown) => projectMemoryExtractionDrafts(input, slots, shaped<MemoryExtractionModelDraft>((structured as { drafts: unknown[] } | undefined)?.drafts ?? [], ["text", "evidence"], wellFormed)) };
}

/** The model a Home learns with where it is not one of its own: an evaluation question's Home has none saved. */
export const learningModel = homeBinding<HostTextGeneration>("memory-learning-model");

/** One registered Host generation for all fixed destinations. The SDK owns admission and candidate writes. */
export function memoryExtractor(homeDirectory: string, generation: () => HostTextGeneration | undefined = () => learningModel.get(homeDirectory) ?? hostTextGeneration({ homeDirectory }),
  messageTaken: (caller: AgentMemoryCaller, signal: AbortSignal) => Promise<void> = async () => {}): AgentMemoryExtractor {
  return { async extract(caller, input) {
    const generate = generation();
    if (!generate) throw new ActionError("actions.model_required", "No text model for memory extraction", { text_key: "common.error.model-required" });
    input.signal.throwIfAborted();
    const asks = extractionOf(input), data = fencedMaterials(asks.payload, randomBytes(8).toString("hex"));
    // The Host checks again once the answer has arrived (its receipt comes first): from then on the recheck is told so, and a change
    // the person made meanwhile marks the suggestions for review instead of refusing an answer already paid for (decision 70).
    let arrived = false;
    const prompt = input.trigger === "app-scheduled" ? materialPrompt(homeDirectory, MEMORY_MATTER, data) : materialPrompt(homeDirectory, MEMORY_EXTRACT, data);
    const result = await generate(prompt.user, promptRequest(prompt, {
      structured: asks.structured, signal: input.signal,
      timeoutMs: "until-cancelled", maxOutputTokens: "model-window", beforeDispatch: async () => { await messageTaken(caller, input.signal); await input.before_dispatch(arrived); },
      onReceipt: () => { arrived = true; }, origin: hostTextOrigin({ actor_id: caller.actor_id, project_id: caller.project_id }),
    }));
    result.validateResult(); await messageTaken(caller, input.signal); input.signal.throwIfAborted();
    if (result.structured === undefined) {
      recordKeptMemoryReply(homeDirectory, caller, (input.trigger === "app-scheduled" ? MEMORY_MATTER : MEMORY_EXTRACT).prompt_id, result);
      throw unread();
    }
    const projected = asks.drafts(result.structured);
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

// --- Memory upkeep & object title resolution ---

// What the model is asked for: the pairs' fields, named but not required; each pair is checked on its own below and one that is not
// a pair is left out alone.
const PAIRS_SCHEMA = {
  type: "object",
  properties: { duplicates: { type: "array", items: { type: "array", items: { type: "string" } } },
    conflicts: { type: "array", items: { type: "object", properties: { a: { type: "string" }, b: { type: "string" }, why: { type: "string" } } } } },
  required: ["duplicates", "conflicts"],
} satisfies PrologueStructuredRequest["schema"];

/** What summing up is asked for, and one of each as it must be: what is not is left out alone. */
const PATTERNS_SCHEMA = { type: "object", required: ["patterns", "file", "new_cards"], properties: {
  patterns: { type: "array", items: { type: "object", properties: { of: { type: "string", description: "id from patterns it takes the place of, or omitted" }, kind: { type: "string", description: "preference, convention, fact or experience" }, text: { type: "string" },
    rests_on: { type: "array", items: { type: "string" } }, card: { type: "string", description: "id from cards or new_cards, or omitted" }, check_first: { type: "boolean" } } } },
  file: { type: "array", items: { type: "object", properties: { memory: { type: "string" }, card: { type: "string", description: "id from cards or new_cards" } } } },
  new_cards: { type: "array", items: { type: "object", properties: { id: { type: "string", description: "n0, n1, …" }, category: { type: "string", description: "id from categories" }, name: { type: "string" }, keeps: { type: "string" }, open_when: { type: "string" } } } },
} } satisfies PrologueStructuredRequest["schema"];
const word = { type: "string", minLength: 1 } as const;
const patternFormed = compileActionSchema({ type: "object", required: ["kind", "text", "rests_on"], properties: { of: word, kind: { type: "string", enum: ["preference", "convention", "fact", "experience"] }, text: word, rests_on: { type: "array", minItems: 1, items: word }, card: word, check_first: { type: "boolean" } } } satisfies NonNullable<PrologueStructuredRequest["schema"]>);
const filingFormed = compileActionSchema({ type: "object", required: ["memory", "card"], properties: { memory: word, card: word } } satisfies NonNullable<PrologueStructuredRequest["schema"]>);
const newCardFormed = compileActionSchema({ type: "object", required: ["id", "category", "name", "keeps", "open_when"], properties: { id: word, category: word, name: word, keeps: word, open_when: word } } satisfies NonNullable<PrologueStructuredRequest["schema"]>);
function patternsTold(structured: unknown): PatternsTold | null {
  const { patterns, file, new_cards } = (structured ?? {}) as Record<string, unknown>, rows = (value: unknown) => Array.isArray(value) ? value.map(saidOf) : [];
  if (!Array.isArray(patterns) && !Array.isArray(file)) return null;
  return { patterns: rows(patterns).filter((one): one is PatternsTold["patterns"][number] => patternFormed(one)), file: rows(file).filter((one): one is PatternsTold["file"][number] => filingFormed(one)),
    new_cards: rows(new_cards).filter((one): one is PatternsTold["new_cards"][number] => newCardFormed(one)) };
}

/** Whether the names were changed in one way, and which show it. */
/** `each` is for the model alone: told what was done to every one first, it makes no habit of two things that were done once. */
const habitSchema = (ids: string) => ({ type: "object", properties: { each: { type: "array", items: { type: "object", properties: { id: { type: "string" }, done: { type: "string" } } } }, habit: { type: "object", properties: { text: { type: "string" }, shown_by: { type: "array", items: { type: "string" }, description: ids } } } } }) satisfies PrologueStructuredRequest["schema"];
const habitFormed = compileActionSchema({ type: "object", required: ["text", "shown_by"], properties: { text: word, shown_by: { type: "array", minItems: 1, items: word } } } satisfies NonNullable<PrologueStructuredRequest["schema"]>);
function habitTold(structured: unknown): HabitTold | null {
  if (!structured || typeof structured !== "object") return null;
  const habit = saidOf((structured as { habit?: unknown }).habit);
  return habitFormed(habit) ? { habit: habit as NonNullable<HabitTold["habit"]> } : {};
}

/**
 * One upkeep pass (specs/archive/memory-system §6.4): the memory service's deterministic rules, with the model only asked for
 * possible duplicates and contradictions (they go to the person), and each memory's object checked through its own
 * plugin's reader — never a plugin's store.
 */
export async function runUpkeep(service: MemoryService, input: { homeDirectory: string; localHost: HostPersonEntry; caller: MemoryCaller;
  /** The person pressed for it. */
  asked?: true;
  assistantSources?: Pick<AssistantMemorySourcePort, "choiceOf">;
  generate?: HostTextGeneration | undefined; signal?: AbortSignal; beforeDispatch?: () => void | Promise<void> }): Promise<MemoryUpkeepReport> {
  const signal = input.signal ?? input.caller.signal;
  const caller = signal && input.caller.signal !== signal ? { ...input.caller, signal } : input.caller;
  const generate = "generate" in input ? input.generate : learningModel.get(input.homeDirectory) ?? hostTextGeneration({ homeDirectory: input.homeDirectory });
  // One upkeep pass checks many objects; the reads of one project share that project's person context (N42), and every read
  // still re-checks the person's grants through the same caller.
  const contextFor = upkeepContexts(input.localHost);
  /**
   * One question about what the person changed of an AI's, by either prompt (`habits.ts`). Null: the answer was none. It is thought over first: without that,
   * two things that were each done once are made into one habit now and then (decision 164, tried with `deepseek-flash` on 2027-01-02).
   */
  const askHabit = async (prompted: OwnedPrompt, structured: { name: string; schema: NonNullable<PrologueStructuredRequest["schema"]> }, asked: object, project_id: string | null): Promise<HabitTold | null> => {
    signal?.throwIfAborted();
    const prompt = materialPrompt(input.homeDirectory, prompted, fencedMaterials(asked, randomBytes(8).toString("hex")));
    const result = await generate!(prompt.user, promptRequest(prompt, { structured, mayThink: true, maxOutputTokens: "model-window", ...(signal ? { signal } : {}),
      ...(input.beforeDispatch ? { beforeDispatch: input.beforeDispatch } : {}), origin: hostTextOrigin({ actor_id: caller.actor_id, project_id }) }));
    signal?.throwIfAborted();
    result.validateResult();
    const told = habitTold(result.structured);
    if (!told) recordKeptMemoryReply(input.homeDirectory, { actor_id: caller.actor_id, project_id }, prompted.prompt_id, result);
    return told;
  };
  return service.upkeep(caller, {
    ...(input.asked ? { asked: true as const } : {}),
    onUnfinished: error => hostLog.warn("memory", "deletion_unfinished", error),
    onFailed: error => hostLog.warn("memory", "upkeep_incomplete", error),
    ...(generate ? { introduction: { card_id: ABOUT_YOU_CARD, sort: async introduction => {
      await input.beforeDispatch?.();
      return introductionNotes(input.homeDirectory, introduction, signal ?? new AbortController().signal, () => generate, { beforeDispatch: input.beforeDispatch, all: true });
    } }, tidy: async (entries, spaces) => {
      // Counted for the one project they are used in; what is used in several, everywhere or in the personal space belongs to none.
      const project_id = spaces.length === 1 ? switchesOf(spaces[0]!).project_id : null;
      signal?.throwIfAborted();
      await input.beforeDispatch?.();
      signal?.throwIfAborted();
      const prompt = materialPrompt(input.homeDirectory, MEMORY_TIDY, fencedMaterials({ memories: entries }, randomBytes(8).toString("hex")));
      const result = await generate(prompt.user, promptRequest(prompt, {
        structured: { name: "memory_pairs", schema: PAIRS_SCHEMA }, maxOutputTokens: "model-window",
        ...(signal ? { signal } : {}),
        ...(input.beforeDispatch ? { beforeDispatch: input.beforeDispatch } : {}),
        origin: hostTextOrigin({ actor_id: caller.actor_id, project_id }),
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
    }, patterns: async (asked, spaces) => {
      const project_id = spaces.length === 1 ? switchesOf(spaces[0]!).project_id : null;
      signal?.throwIfAborted();
      const prompt = materialPrompt(input.homeDirectory, MEMORY_PATTERNS, fencedMaterials(asked, randomBytes(8).toString("hex")));
      const result = await generate(prompt.user, promptRequest(prompt, {
        structured: { name: "memory_patterns", schema: PATTERNS_SCHEMA }, maxOutputTokens: "model-window", ...(signal ? { signal } : {}),
        ...(input.beforeDispatch ? { beforeDispatch: input.beforeDispatch } : {}), origin: hostTextOrigin({ actor_id: caller.actor_id, project_id }),
      }));
      signal?.throwIfAborted();
      result.validateResult();
      const told = patternsTold(result.structured);
      if (!told) recordKeptMemoryReply(input.homeDirectory, { actor_id: caller.actor_id, project_id }, MEMORY_PATTERNS.prompt_id, result);
      return told;
    }, renames: { workName: id => {
      // Nothing is learned from one that was ever in 无痕: the work says so until it has a conversation, and that from then on.
      try {
        const choice = input.assistantSources?.choiceOf(caller.actor_id, id);
        return choice?.renamed && !choice.remembering?.incognito && !choice.remembering?.ended_at && (!choice.session_id || service.keeps({ ...caller, person: undefined, consumer: "assistant", session_id: choice.session_id })) ? choice.title : undefined;
      } catch { return undefined; }
    }, ask: (asked, project_id) => askHabit(MEMORY_RENAMES, { name: "memory_renames", schema: habitSchema("ids from renames") }, asked, project_id) },
    layouts: { ask: (asked, project_id) => askHabit(MEMORY_LAYOUTS, { name: "memory_layouts", schema: habitSchema("ids from changes") }, asked, project_id) } } : {}),
    keptFromAi: ({ project_id, kind, id }) => !!project_id && input.localHost.search?.keptFromAi(project_id, { kind, id }) === true,
    objectState: ref => objectState(input.localHost, ref, contextFor, signal),
  });
}

/** The person's context in each project (the Home's own under one key), prepared on first use and kept for one upkeep pass. */
function upkeepContexts(host: HostPersonEntry): (reference: LocalHostProjectReference | undefined) => Promise<ActionCallContext> {
  const pending = new Map<string, Promise<ActionCallContext>>();
  return reference => {
    const key = reference?.project_id ?? "";
    let context = pending.get(key);
    if (!context) {
      context = localOwnerContext(host, reference);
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
  const context = existing ?? await localOwnerContext(localHost, reference);
  const views: readonly ActionView[] = await Promise.resolve(client.discover(context)).catch(() => []);
  const out: Record<string, { title: string; owner: string }> = {};
  for (const object of unique) {
    const reader = findSubjectReader(views, object.kind, { plugin_id: object.plugin_id });
    if (reader.found !== "one") continue;
    const read = await Promise.resolve(client.invoke(context, actionReferenceOf(reader.view),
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
      await client.invoke(context, actionReferenceOf(view), { subject_id: ref.id });
      return "ok";
    } catch (error) {
      if (signal?.aborted) throw error;
      if (readerOutcome(String(errorCode(error) ?? "")) !== "missing") allMissing = false;
    }
  }
  return allMissing ? "missing" : "unknown";
}
