import { randomBytes, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ActionError, findSubjectReader, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { formatLocalDate } from "@molis-ai/molis-work-contracts/platform/local-date";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type {
  AgentMemoryExtractionDraft, AgentMemoryExtractionRequest, AgentMemoryExtractor,
  AgentScheduleCapability, AgentScheduledTask,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryUpkeepReport } from "@molis-ai/molis-work-contracts/services/memory";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import {
  reportedPromptTotal, reportedTokenTotal,
  type PrologueNodeAdapterOptions, type PrologueStructuredRequest, type PrologueTextResult,
} from "@molis-ai/molis-work-service-agent-host";
import { sameText, sameWords, type MemoryCaller, type MemoryService } from "@molis-ai/molis-work-service-memory";
import { rankTextCandidates } from "@molis-ai/molis-work-storage";
import { materialPrompt, promptRequest } from "../agent-definitions/instructions.js";
import { MEMORY_EXTRACT, MEMORY_RECALL, MEMORY_TIDY } from "../agent-definitions/system-prompts.js";
import { hostTextGeneration, type HostTextGeneration } from "../host-complete-text.js";
import { hostTextOrigin, mergeHostTextReceipts, observeHostTextUsage } from "../host-text-observation.js";
import { LOCAL_OWNER_PERMISSIONS } from "../local-owner-permissions.js";
import { localWebActionContext } from "../local-web-actions.js";
import { createHostObservation } from "../observation-host.js";
import { liveObservation } from "../observation-live.js";
import type { MolisWorkLocalHost } from "../project-host.js";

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

interface ExtractionDraft {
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
    const drafts = ((result.structured as { drafts: unknown[] } | undefined)?.drafts ?? []).filter((draft): draft is ExtractionDraft => wellFormed(draft));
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

// --- Memory recall selection model ---

type Selection = NonNullable<NonNullable<PrologueNodeAdapterOptions["memory"]>["selection"]>;

/** A round uses its own model selection and dispatch grant. The model can only choose among local index matches. */
export function modelMemorySelection(home: string, generation = hostTextGeneration): Selection {
  return { algorithm: "molis-full-text-model", rank: rankTextCandidates, async select(input) {
    const generate = generation({ homeDirectory: home, selection: input.model });
    if (!generate) throw new ActionError("actions.model_required", "No text model for memory selection", { text_key: "common.error.model-required" });
    const data = fencedMaterials({ task: input.query, candidates: input.candidates }, randomUUID());
    const prompt = materialPrompt(home, MEMORY_RECALL, data);
    const onReceipt = observeHostTextUsage(home, hostTextOrigin({ actor_id: input.caller.actor_id, project_id: input.caller.project_id }), MEMORY_RECALL.prompt_id);
    const result = await generate(prompt.user, promptRequest(prompt, { signal: input.signal, beforeDispatch: input.beforeDispatch, assertDispatchCurrent: input.assertCurrent,
      maxOutputTokens: "model-window", keepPartialOnCancel: true, ...(onReceipt ? { onReceipt } : {}), structured: { name: "memory_selection", schema: {
        type: "object", additionalProperties: false, properties: { positions: { type: "array", items: { type: "integer" } } }, required: ["positions"],
      } } }));
    result.validateResult();
    const allowed = new Set(input.candidates.map(candidate => candidate.position));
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
const isPair = (value: unknown): value is [string, string] => Array.isArray(value) && value.length === 2 && value.every(id => typeof id === "string");
const conflictOf = (value: unknown): { a: string; b: string; why: string } | undefined => {
  const { a, b, why } = (value ?? {}) as { a?: unknown; b?: unknown; why?: unknown };
  return typeof a === "string" && typeof b === "string" ? { a, b, why: typeof why === "string" ? why : "" } : undefined;
};

/**
 * One upkeep pass (specs/archive/memory-system §6.4): the memory service's deterministic rules, with the model only asked for
 * possible duplicates and contradictions (they go to the person), and each memory's object checked through its own
 * plugin's reader — never a plugin's store.
 */
export async function runUpkeep(service: MemoryService, input: { homeDirectory: string; localHost: MolisWorkLocalHost; caller: MemoryCaller; projects: readonly string[];
  generate?: HostTextGeneration | undefined; signal?: AbortSignal; beforeDispatch?: () => void | Promise<void> }): Promise<MemoryUpkeepReport> {
  const signal = input.signal ?? input.caller.signal;
  const caller = signal && input.caller.signal !== signal ? { ...input.caller, signal } : input.caller;
  const generate = "generate" in input ? input.generate : hostTextGeneration({ homeDirectory: input.homeDirectory });
  // One upkeep pass checks many objects; the reads of one project share that project's person context (N42), and every read
  // still re-checks the person's grants through the same caller.
  const contextFor = upkeepContexts(input.localHost);
  return service.upkeep(caller, {
    projects: input.projects,
    ...(generate ? { tidy: async (entries, project_id) => {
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
      if (result.structured === undefined) {
        recordKeptMemoryReply(input.homeDirectory, { actor_id: caller.actor_id, project_id }, MEMORY_TIDY.prompt_id, result);
        return null;
      }
      const { duplicates, conflicts } = result.structured as { duplicates: unknown[]; conflicts: unknown[] };
      return { duplicates: duplicates.filter(isPair), conflicts: conflicts.flatMap(one => conflictOf(one) ?? []) };
    } } : {}),
    objectState: ref => objectState(input.localHost, ref, contextFor, signal),
  });
}

const memoryContext = (host: MolisWorkLocalHost, reference: LocalHostProjectReference | undefined) => localWebActionContext(host, reference, LOCAL_OWNER_PERMISSIONS);

/** The person's context in each project (the Home's own under one key), prepared on first use and kept for one upkeep pass. */
function upkeepContexts(host: MolisWorkLocalHost): (reference: LocalHostProjectReference | undefined) => Promise<ActionCallContext> {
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

/** The key of a memory's associated object in `objectTitles`' answer: its plugin, kind and id. */
export const memoryObjectKey = (object: { plugin_id: string; kind: string; id: string }) => `${object.plugin_id}/${object.kind}:${object.id}`;

/**
 * The names of the objects memories are limited to, read through their owners' readers: each object's kind's one reader in this
 * directory, and only when that reader's plugin is the plugin the memory names (batch 44 C3; no plugin is named here). Unreadable
 * ones are left out. A caller that already holds this request's person context passes it, so one request prepares one (N42).
 */
export async function objectTitles(localHost: MolisWorkLocalHost, reference: LocalHostProjectReference | undefined,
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
async function objectState(localHost: MolisWorkLocalHost, ref: { kind: string; id: string; project_id: string | null },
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

/**
 * What a reader's refusal says about the object: gone, archived or no longer ours to read (the platform's
 * `actions.subject_unavailable` among them) pauses what rests on it — reversibly, it resumes once readable again;
 * anything else (a busy or failing service) tells nothing, and nothing changes.
 */
const MISSING_EXACT_CODES = new Set([
  "actions.subject_unavailable",
  "actions.forbidden",
  "actions.not_found",
  "actions.permission_denied",
]);
const MISSING_CODE_SUFFIXES = new Set(["not_found", "missing", "deleted", "forbidden", "permission", "permission_denied"]);

export function readerOutcome(code: string): "missing" | "unknown" {
  if (MISSING_EXACT_CODES.has(code)) return "missing";
  const suffix = code.slice(code.lastIndexOf(".") + 1);
  return MISSING_CODE_SUFFIXES.has(suffix) ? "missing" : "unknown";
}

const UPKEEP_STALE_MS = 26 * 3_600_000;
const localDay = (at: Date) => formatLocalDate(at);

/**
 * Where the next daily upkeep goes, in order of preference: one key per local calendar day, so the key always names the
 * day the upkeep is for. The regular slot is four in the morning local time. When the last upkeep is more than a day old
 * (Molis Work was not running), a catch-up comes first, soon after `now`, under its own key for that local day.
 */
export function memoryUpkeepSlots(after: Date, lastAt: string | undefined, now: Date): { key: string; due_at: string }[] {
  const due = new Date(after);
  due.setHours(4, 0, 0, 0);
  if (due.getTime() <= after.getTime()) due.setDate(due.getDate() + 1);
  const regular = { key: `memory-upkeep:${localDay(due)}`, due_at: due.toISOString() };
  if (lastAt !== undefined && !(now.getTime() - Date.parse(lastAt) > UPKEEP_STALE_MS)) return [regular];
  return [{ key: `memory-upkeep:catch-up:${localDay(now)}`, due_at: new Date(now.getTime() + 60_000).toISOString() }, regular];
}

const PENDING: ReadonlySet<AgentScheduledTask["state"]> = new Set(["queued", "running", "reconcile-required"]);

/**
 * Queues the next upkeep unless one is already waiting. A slot whose task has finished (done, failed or cancelled), or is
 * the task now running and asking for its successor (`current`), is passed over for the next one: a failed catch-up falls
 * back to four o'clock rather than leaving nothing queued.
 */
export async function queueMemoryUpkeep(input: { schedule: Pick<AgentScheduleCapability, "find" | "enqueue">; kind: string; after: Date;
  lastAt: string | undefined; now?: Date; current?: string; session(): Promise<string>; assertCurrent(): void }): Promise<void> {
  for (const slot of memoryUpkeepSlots(input.after, input.lastAt, input.now ?? new Date())) {
    const found = input.schedule.find(slot.key);
    if (found && found.key !== input.current && PENDING.has(found.state)) return;
    if (found) continue;
    const session_id = await input.session();
    input.assertCurrent();
    await input.schedule.enqueue({ key: slot.key, session_id, kind: input.kind, payload: {}, due_at: slot.due_at, max_attempts: 2 });
    return;
  }
}

/** One upkeep task: whether it succeeds or fails, the next one is queued before the task returns or rethrows. */
export async function runMemoryUpkeepTask(run: () => Promise<unknown>, queueNext: () => Promise<void>, warn: (error: unknown) => void): Promise<void> {
  try { await run(); }
  finally { await queueNext().catch(warn); }
}
