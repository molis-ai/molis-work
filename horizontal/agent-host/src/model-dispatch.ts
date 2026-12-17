import type { SupplementClause } from "./supplement-context.js";
import { randomUUID } from "node:crypto";
import type { OwnedPrompt, PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentPromptResolver } from "./index.js";
import { promptKey, PromptSelection } from "@molis-ai/molis-work-service-prompts";
import { agentErrors } from "./errors.js";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentFrozenSubagentRole } from "@molis-ai/molis-work-contracts/services/agent-host";

/** Each handout or continuation owns one send, even when several runs share the same frozen role. */
export type ChildPromptDispatch = (pluginId: string, role: AgentFrozenSubagentRole) => ReturnType<typeof promptDispatch>;

/** Offsets address the frozen text itself (not its display title or the reader's header). */
export type SelectMaterial = (id: string | null, start?: number, end?: number) => void;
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
 * check and notification apart: it can recheck during setup and after the answer without reporting a send.
 */
export function modelDispatch(check: () => Promise<Fence>, sent: Sent, select?: SelectPrompt, materials?: MaterialDispatch): () => Promise<Fence>;
export function modelDispatch(check: () => void | Promise<void>, sent: Sent, select?: SelectPrompt, materials?: MaterialDispatch): () => Promise<void>;
export function modelDispatch(check: Check, sent: Sent, select?: SelectPrompt, materials?: MaterialDispatch): Check {
  const submitted = () => { materials?.inline(); sent(); };
  return Object.assign(async () => {
    const fence = await check();
    if (typeof fence === "function") return () => { requireSynchronous(fence()); submitted(); };
    submitted();
  }, { [parts]: { check, sent, select, materials } });
}

export function dispatchParts<T extends Check>(beforeDispatch: (T & { [parts]?: { check: T; sent: Sent; select?: SelectPrompt; materials?: MaterialDispatch } }) | undefined) {
  return beforeDispatch?.[parts] ?? { check: beforeDispatch, sent: undefined, select: undefined, materials: undefined };
}
