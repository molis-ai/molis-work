import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentFrozenSubagentRole } from "@molis-ai/molis-work-contracts/services/agent-host";

/** Each handout or continuation owns one send, even when several runs share the same frozen role. */
export type ChildPromptDispatch = (pluginId: string, role: AgentFrozenSubagentRole) => () => void;

type Fence = () => void;
type Sent = (sidePrompt?: string) => void;
type Check = () => void | Fence | Promise<void | Fence>;
const parts = Symbol("model dispatch");

/**
 * A model port calls beforeDispatch at send. A port with further checks (the Host, then Prologue) takes the same
 * check and notification apart: it can recheck during setup and after the answer without reporting a send.
 */
export function modelDispatch(check: () => Promise<Fence>, sent: Sent): () => Promise<Fence>;
export function modelDispatch(check: () => void | Promise<void>, sent: Sent): () => Promise<void>;
export function modelDispatch(check: Check, sent: Sent): Check {
  return Object.assign(async () => {
    const fence = await check();
    if (typeof fence === "function") return () => { requireSynchronous(fence()); sent(); };
    sent();
  }, { [parts]: { check, sent } });
}

export function dispatchParts<T extends Check>(beforeDispatch: (T & { [parts]?: { check: T; sent: Sent } }) | undefined) {
  return beforeDispatch?.[parts] ?? { check: beforeDispatch, sent: undefined };
}
