import type { SupplementClause } from "./supplement-context.js";
import { randomUUID } from "node:crypto";
import type { OwnedPrompt, PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentPromptResolver } from "./index.js";
import { promptKey } from "@molis-ai/molis-work-service-prompts";
import { agentErrors } from "./errors.js";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentFrozenSubagentRole } from "@molis-ai/molis-work-contracts/services/agent-host";

/** Each handout or continuation owns one send, even when several runs share the same frozen role. */
export type ChildPromptDispatch = (pluginId: string, role: AgentFrozenSubagentRole) => ReturnType<typeof promptDispatch>;

type Fence = () => void;
type Sent = (sidePrompt?: string) => void;
type Check = () => void | Fence | Promise<void | Fence>;
export type SelectPrompt = (prompt: OwnedPrompt | SupplementClause, sidePrompt?: string) => void;

/** Resolve fixed clauses at composition and account only for the calls that cross the dispatch fence.
 * Each logical send owns a set, including clauses selected after a tool result. A retry reuses the set. */
export function promptDispatch(resolver: AgentPromptResolver | undefined, pluginId: string, callId?: string) {
  const calls = new Map<string | undefined, { id: string; used: Map<string, PromptUse | null>; dirty: boolean }>();
  function scope(side?: string) {
    let call = calls.get(side);
    if (!call) {
      call = { id: !side && callId ? callId : randomUUID(), used: new Map(), dirty: false };
      calls.set(side, call);
    }
    return call;
  }
  function add(use: PromptUse, side?: string) {
    const call = scope(side);
    if (!call.used.has(use.key)) { call.used.set(use.key, use); call.dirty = true; }
  }
  function select(prompt: OwnedPrompt | SupplementClause, side?: string) {
    if (!resolver || prompt.class !== "internal") throw agentErrors.capability_unavailable("缺少已登记的内部提示词");
    const { owner_id, prompt_id } = prompt;
    if ("body" in prompt && scope(side).used.has(promptKey(owner_id, prompt_id))) return;
    const { use } = resolver.inForce(owner_id, prompt_id, "body" in prompt ? prompt : undefined);
    if (!("body" in prompt) && (use.hash !== prompt.hash || use.user_revision !== null)) {
      throw agentErrors.capability_unavailable("补充的内部指令已变化，不能沿用原记录");
    }
    add(use, side);
  }
  function sent(side?: string) {
    const call = calls.get(side);
    if (!call?.dirty || !resolver) return;
    call.dirty = false;
    for (const [key, use] of call.used) {
      if (!use) continue;
      resolver.recordUse(use, `agent:${pluginId}`, call.id);
      call.used.set(key, null);
    }
  }
  return { add, select, sent };
}

const parts = Symbol("model dispatch");

/**
 * A model port calls beforeDispatch at send. A port with further checks (the Host, then Prologue) takes the same
 * check and notification apart: it can recheck during setup and after the answer without reporting a send.
 */
export function modelDispatch(check: () => Promise<Fence>, sent: Sent, select?: SelectPrompt): () => Promise<Fence>;
export function modelDispatch(check: () => void | Promise<void>, sent: Sent, select?: SelectPrompt): () => Promise<void>;
export function modelDispatch(check: Check, sent: Sent, select?: SelectPrompt): Check {
  return Object.assign(async () => {
    const fence = await check();
    if (typeof fence === "function") return () => { requireSynchronous(fence()); sent(); };
    sent();
  }, { [parts]: { check, sent, select } });
}

export function dispatchParts<T extends Check>(beforeDispatch: (T & { [parts]?: { check: T; sent: Sent; select?: SelectPrompt } }) | undefined) {
  return beforeDispatch?.[parts] ?? { check: beforeDispatch, sent: undefined, select: undefined };
}
