import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "../project-host-ports.js";
import { formatLocalDate } from "@molis-ai/molis-work-contracts/platform/local-date";
import { randomBytes } from "node:crypto";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { findSubjectReader, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryUpkeepReport } from "@molis-ai/molis-work-contracts/services/memory";
import type { AgentScheduleCapability, AgentScheduledTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryCaller, MemoryService } from "@molis-ai/molis-work-service-memory";
import { MEMORY_TIDY } from "../agent-definitions/system-prompts.js";
import { materialPrompt, promptRequest } from "../agent-definitions/instructions.js";
import { hostTextGeneration, type HostTextGeneration } from "../host-complete-text.js";
import { hostTextOrigin, observeHostTextUsage } from "../host-text-observation.js";
import type { PrologueStructuredRequest } from "@molis-ai/molis-work-service-agent-host";
import { recordKeptMemoryReply } from "./memory-reply.js";
import { localWebActionContext } from "../local-web-actions.js";
import { LOCAL_OWNER_PERMISSIONS } from "../local-owner-permissions.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";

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
export async function runUpkeep(service: MemoryService, input: { homeDirectory: string; localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects; caller: MemoryCaller; projects: readonly string[];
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

const memoryContext = (host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, reference: LocalHostProjectReference | undefined) => localWebActionContext(host, reference, LOCAL_OWNER_PERMISSIONS);

/** The person's context in each project (the Home's own under one key), prepared on first use and kept for one upkeep pass. */
function upkeepContexts(host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects): (reference: LocalHostProjectReference | undefined) => Promise<ActionCallContext> {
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
export async function objectTitles(localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, reference: LocalHostProjectReference | undefined,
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
async function objectState(localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, ref: { kind: string; id: string; project_id: string | null },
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
