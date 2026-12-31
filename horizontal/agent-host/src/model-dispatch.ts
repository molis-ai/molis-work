import { DEFAULT_PROMPT_CACHE_MODE, modelEndpointUrl, type ModelApiFormat, type ModelProviderRecord, type ModelRecord } from "@molis-ai/molis-work-contracts/services/models";
import type { PrologueModelConfiguration } from "./adapters/prologue.js";
import type { SupplementClause } from "./material-instructions.js";
import { randomUUID } from "node:crypto";
import type { OwnedPrompt, PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentPromptResolver } from "./index.js";
import { promptKey, PromptSelection } from "@molis-ai/molis-work-service-prompts";
import { agentErrors } from "./errors.js";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentFrozenSubagentRole } from "@molis-ai/molis-work-contracts/services/agent-host";

/**
 * Turn what the user configured in settings into what a Runtime is started
 * with.
 *
 * Nothing here invents a default. A provider that is disabled, has no key, or
 * has no enabled model resolves to null, and the adapter then reports
 * `needs_setup` — which is a state the user can act on, unlike a Run that fails
 * at the provider with a key that was never there.
 */

/**
 * Our API-format names, mapped to the protocol keys Prologue looks up.
 *
 * Two vocabularies on purpose. Ours is user-facing: the settings page says
 * `/v1/messages` and `/chat/completions`, which is what somebody copying a
 * provider's documentation recognises. Prologue's is its own adapter key.
 * Renaming ours to match would let another system's internals surface on a
 * screen the user reads.
 *
 * Passing ours straight through was a real defect: Prologue selects the
 * adapter by exact string and throws `MODEL_PROTOCOL_UNSUPPORTED` for anything
 * else, so **every Run started this way failed before reaching a model**. The
 * compiler could not catch it — both sides are `string` — and neither could the
 * test, which asserted our own name and therefore only checked that we agreed
 * with ourselves. `tests/model-protocol-mapping.test.ts` now pins this table
 * against Prologue's own adapter list instead.
 */
const PROLOGUE_PROTOCOL: Partial<Record<ModelApiFormat, string>> = {
  "anthropic-messages": "anthropic-compatible",
  "openai-chat-completions": "openai-compatible",
};

export function prologueProtocolFor(format: ModelApiFormat): string {
  const protocol = PROLOGUE_PROTOCOL[format];
  if (!protocol) throw new Error(`Protocol ${format} does not support text completion`);
  return protocol;
}

/**
 * How a known service reads a request, beyond what its protocol says. Only what was tried against that service: another one speaking the
 * same protocol may refuse it.
 */
export interface ModelWireTraits {
  /** It takes its own reasoning back on the next request, of the same tool loop or of the next round. */
  replay_reasoning?: true;
}

export interface ResolvedModelSelection {
  wire?: ModelWireTraits;
  provider: ModelProviderRecord;
  model: ModelRecord;
  /** The real key, read from the Host's secret store at call time. */
  api_key: string;
}

interface ModelSelectionPort {
  /** The selection to start with, or null when nothing usable is configured. */
  resolve(): ResolvedModelSelection | null | Promise<ResolvedModelSelection | null>;
}

/**
 * Map a resolved selection onto the Prologue adapter's port.
 *
 * `credential_ref` stays a reference rather than the key: the adapter never
 * receives a secret, and the execution owner resolves the reference through its
 * own secrets service.
 *
 * The Node adapter exchanges this reference with Prologue's credential store.
 * This mapper never puts key material in an execution record.
 */
export function prologueModelConfiguration(
  selection: ResolvedModelSelection | null,
): PrologueModelConfiguration | null {
  if (selection === null) return null;
  return {
    protocol: prologueProtocolFor(selection.provider.api_format),
    endpoint: modelEndpointUrl(selection.provider),
    model: selection.model.model_id,
    credential_ref: selection.provider.credential_ref,
    ...(selection.model.context_tokens ? { context_tokens: selection.model.context_tokens } : {}),
    ...(selection.model.max_output_tokens ? { max_output_tokens: selection.model.max_output_tokens } : {}),
    ...(selection.model.compact_at_percent ? { compact_at_percent: selection.model.compact_at_percent } : {}),
    // A provider that names no mode gets the default (`best-effort`, D-53). Left out when off, so nothing downstream has to special-case it.
    ...((selection.provider.prompt_cache ?? DEFAULT_PROMPT_CACHE_MODE) === "off"
      ? {}
      : { prompt_cache: selection.provider.prompt_cache ?? DEFAULT_PROMPT_CACHE_MODE }),
    ...(selection.provider.thinking && selection.provider.thinking !== "off" ? { thinking: selection.provider.thinking }
      : selection.model.thinking_off === true ? { thinking_off: true as const } : {}),
    ...(selection.model.vision === undefined ? {} : { vision: selection.model.vision }),
    ...(selection.model.reasoning_effort === true ? { reasoning_effort: true as const } : {}),
    ...(selection.wire ? { wire: selection.wire } : {}),
  };
}

/** Build the adapter's `modelConfiguration` port from a selection source. */
export function createModelConfigurationPort(
  port: ModelSelectionPort,
): () => Promise<PrologueModelConfiguration | null> {
  return async () => prologueModelConfiguration(await port.resolve());
}

/** Each handout or continuation owns one send, even when several runs share the same frozen role. */
export type ChildPromptDispatch = (pluginId: string, role: AgentFrozenSubagentRole) => ReturnType<typeof promptDispatch> & {
  /** What the plugin adds now to the platform's words on what a summary keeps; its use goes out with each summary, under the prompt's id. */
  summary(promptId: string): string;
};

/** Offsets address the frozen text itself (not its display title or the reader's header). */
type SelectMaterial = (id: string | null, start?: number, end?: number) => void;

export type MaterialSpan = { readonly start: number; readonly end: number; readonly use: PromptUse };

export interface MaterialDispatch {
  /** Only the Host can attach frozen uses. No words or references to the caller's live authority are retained. */
  readonly taskSpans?: readonly MaterialSpan[];
  replay(source: readonly MaterialSpan[] | PromptUse | undefined, start?: number, end?: number): void;
  /** Adapters that submit their inputs as given use the Host's inline selection. */
  inline(): void;
  /** An adapter that plans its own delivery selects only the blocks and ranges it actually delivers. */
  select: SelectMaterial;
  /** Hold only this run's referenced role documents and select them on a real page. */
  deferInstructions(ids: Iterable<string>): (id: string) => void;
}

type Fence = () => void;

/** The SDK reports the tool surface separately, after its response. Never spend a pending page on that later receipt. */
export type Sent = (sidePrompt?: string, tools?: readonly OwnedPrompt[]) => void;

type Check = () => void | Fence | Promise<void | Fence>;

export type SelectPrompt = (prompt: OwnedPrompt | SupplementClause, sidePrompt?: string, stage?: "tool") => PromptUse | undefined;

/** Resolve fixed clauses at composition and account only for the calls that cross the dispatch fence.
 * Each logical send owns a set, including clauses selected after a tool result. A retry reuses the set. */
export function promptDispatch(resolver: AgentPromptResolver | undefined, pluginId: string, callId?: string) {
  const calls = new Map<string | undefined, { id: string; used: PromptSelection; tools?: PromptSelection }>();
  function scope(side?: string) {
    let call = calls.get(side);
    if (!call) {
      call = { id: !side && callId ? callId : randomUUID(), used: new PromptSelection() };
      calls.set(side, call);
    }
    return call;
  }
  function add(use: PromptUse, side?: string) {
    scope(side).used.add(use);
  }
  function select(prompt: OwnedPrompt | SupplementClause, side?: string, stage?: "tool") {
    const call = scope(side);
    const selection = stage === "tool" ? (call.tools ??= new PromptSelection()) : call.used;
    if (!resolver || prompt.class !== "internal") throw agentErrors.capability_unavailable("Registered internal prompt is missing", { key: "common.error.invalid" });
    const { owner_id, prompt_id } = prompt;
    // Repeated replies share one receipt, but every body must still match the declaration.
    const { use } = resolver.inForce(owner_id, prompt_id, "body" in prompt ? prompt : undefined);
    if (!("body" in prompt) && (use.hash !== prompt.hash || use.user_revision !== null)) {
      throw agentErrors.capability_unavailable("Supplemental directive changed since registration", { key: "common.error.invalid" });
    }
    // Validate the offer while a missing declaration can still stop the request. Only a wire
    // receipt releases a tool. In particular its parameter hints may be deferred indefinitely.
    if (selection.add(use) && stage === "tool") selection.defer(use.key);
    return use;
  }
  function sent(side?: string, tools?: readonly OwnedPrompt[]) {
    if (!resolver) return;
    const call = scope(side);
    const selection = tools ? call.tools : call.used;
    if (!selection) return;
    for (const part of tools ?? []) selection.include(promptKey(part.owner_id, part.prompt_id));
    selection.sent(use => resolver.recordUse(use, `agent:${pluginId}`, call.id));
  }
  function deferInstructions(ids: Iterable<string>) {
    const { used } = scope();
    // promptInstruction qualifies cross-owner ids. The role's own ids are local to this installation.
    const key = (id: string) => used.has(id) ? id : promptKey(pluginId, id);
    for (const id of ids) used.defer(key(id));
    return (id: string) => used.include(key(id));
  }
  const materials = new Map<string | null, MaterialSpan[]>();
  function tagMaterial(id: string | null, start: number, end: number, use: PromptUse) {
    const spans = materials.get(id) ?? [];
    spans.push({ start, end, use });
    materials.set(id, spans);
  }
  function replay(source: readonly MaterialSpan[] | PromptUse | undefined, start = 0, end = Infinity) {
    if (!source || end <= start) return;
    if ("key" in source) { add(source); return; }
    for (const span of source) if (start < span.end && end > span.start) add(span.use);
  }
  const selectMaterial: SelectMaterial = (id, start, end) => replay(materials.get(id), start, end);
  return { add, select, sent, deferInstructions, tagMaterial, selectMaterial, replay, get taskSpans() { return materials.get(null); } };
}

const parts = Symbol("model dispatch");

/**
 * A model port calls beforeDispatch at send. A port with further checks (the Host, then Prologue) takes the same
 * check and notification apart: it can recheck during setup and after the answer without reporting a send. `fence` is what such a port
 * asks at the transport itself (`assertDispatchCurrent`); called whole, it stands between the two.
 */
export function modelDispatch(check: () => Promise<Fence>, sent: Sent, select?: SelectPrompt, materials?: MaterialDispatch, fence?: () => void): () => Promise<Fence>;

export function modelDispatch(check: () => void | Promise<void>, sent: Sent, select?: SelectPrompt, materials?: MaterialDispatch, fence?: () => void): () => Promise<void>;

export function modelDispatch(check: Check, sent: Sent, select?: SelectPrompt, materials?: MaterialDispatch, fence?: () => void): Check {
  const submitted = () => { fence?.(); materials?.inline(); sent(); };
  return Object.assign(async () => {
    const checked = await check();
    if (typeof checked === "function") return () => { requireSynchronous(checked()); submitted(); };
    submitted();
  }, { [parts]: { check, sent, select, materials } });
}

export function dispatchParts<T extends Check>(beforeDispatch: (T & { [parts]?: { check: T; sent: Sent; select?: SelectPrompt; materials?: MaterialDispatch } }) | undefined) {
  return beforeDispatch?.[parts] ?? { check: beforeDispatch, sent: undefined, select: undefined, materials: undefined };
}
