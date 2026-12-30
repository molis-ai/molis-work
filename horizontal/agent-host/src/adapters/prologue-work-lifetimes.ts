import { createHash } from "node:crypto";
import { isTerminalEventType, type HookContext, type Run } from "@prologue/sdk";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONVERSATION_HOST_TOOLS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { agentErrors } from "../errors.js";
import { AGENT_TOOLS } from "../tool-catalog.js";
import { WORK_LIFETIME_SCHEMA_VERSION, WorkLifetimes, workLifetimeKey, type HeldWork } from "../work-lifetimes.js";
import { stopSdkRun } from "./prologue-common.js";
import type { PrologueEffects } from "./prologue-effects.js";
import type { PrologueStartInput } from "./prologue-node-kit.js";
import type { SessionIndex } from "./prologue-session-index.js";

/** The lifetimes in the Agent's own store, beside its review decisions. */
export function createPrologueWorkLifetimes(effects: PrologueEffects, appId: string): WorkLifetimes {
  const kind = `molis-work-lifetime-${createHash("sha256").update(appId).digest("hex").slice(0, 24)}`, { storage } = effects.host;
  return new WorkLifetimes({
    async read(id) {
      const record = await storage.get({ kind, id });
      if (!record || record.tombstoned) return undefined;
      if (record.metadata.schema !== WORK_LIFETIME_SCHEMA_VERSION) throw agentErrors.work_unreadable("Stored work lifetime is unreadable", { key: "common.error.unavailable" });
      const bytes = await storage.readSecure({ kind, id });
      try { return JSON.parse(new TextDecoder().decode(bytes)); }
      finally { bytes.fill(0); }
    },
    async compareAndSet(id, expectedVersion, value, control) {
      const secureBody = new TextEncoder().encode(JSON.stringify(value));
      try {
        await effects.call({ beforeEffect: control.beforeEffect, assert_current: control.assertCurrent }, async () => {
          if (!storage.commitGuarded) throw agentErrors.capability_unavailable("Work storage requires guarded commits", { key: "common.error.invalid" });
          await storage.commitGuarded([{ kind, id, expectedVersion, metadata: { schema: WORK_LIFETIME_SCHEMA_VERSION }, secureBody }], control.assertCurrent);
        });
      } finally { secureBody.fill(0); }
    },
    async list() {
      const ids: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await storage.list({ kind, limit: 100, ...(cursor ? { cursor } : {}) });
        ids.push(...page.records.flatMap(record => record.tombstoned ? [] : [record.id]));
        cursor = page.cursor;
      } while (cursor);
      return ids;
    },
  });
}

/** Holds the work a round is for, with a synchronous refusal even during its start. */
export async function bindWork(lifetimes: WorkLifetimes, input: PrologueStartInput, owner: SessionIndex["owner"]) {
  if (!input.work) return undefined;
  const subject = assertWorkOwner(input.work, input.character.id, owner);
  const control = {
    beforeEffect: async () => { await input.beforeStart?.(); requireSynchronous(input.assertBeforeStart?.()); },
    assertCurrent: () => { requireSynchronous(input.assertBeforeStart?.()); },
  };
  await lifetimes.ensure(subject, control);
  const held = await lifetimes.capture(subject);
  control.assertCurrent(); held.assertCurrent();
  return boundWork(lifetimes, held);
}

function assertWorkOwner({ subject, session_owner_id: sessionOwner, round_role_id }: NonNullable<PrologueStartInput["work"]>, roleId: string, owner: SessionIndex["owner"]) {
  const { executor } = subject;
  if (subject.actor_id !== owner.actor_id || sessionOwner !== owner.project_id || subject.project_id !== null && subject.project_id !== sessionOwner
    || executor.plugin_id !== owner.plugin_id || executor.install_id !== owner.install_id || (round_role_id ?? executor.role_id) !== roleId) {
    throw agentErrors.work_invalid("Work does not match the original session and role", { key: "common.error.invalid" });
  }
  return subject;
}

/** An explicit child continuation runs in the work as it is open now; it cannot begin or reopen one. */
export async function bindOpenWork(lifetimes: WorkLifetimes, work: PrologueStartInput["work"], roleId: string, owner: SessionIndex["owner"]) {
  return work && boundWork(lifetimes, await lifetimes.capture(assertWorkOwner(work, roleId, owner)));
}

function boundWork(lifetimes: WorkLifetimes, held: HeldWork) {
  const key = workLifetimeKey(held.subject), followed = new Set<() => void>();
  let ended = false;
  const release = lifetimes.subscribe(changed => { if (changed === key) ended = true; });
  const assertCurrent = () => {
    if (ended) throw agentErrors.work_changed("Work ended after the round began", { key: "workbench.agent-host.error.restart-work-changed" });
    held.assertCurrent();
  };
  return { held, assertCurrent,
    /** The person ended this work (S-subtask-stop-record). */
    endedByPerson: () => ended,
    /** A helper round of this work: once the work ended none starts, and one that waited for an answer does not go on with it. */
    follow(run: Run) {
      const stop = () => void stopSdkRun(run).catch(() => undefined);
      if (ended) { stop(); return; }
      const leave = run.subscribe(event => {
        if (isTerminalEventType(event.type)) { followed.delete(leave); queueMicrotask(leave); }
        else if (ended && (event.type === "pending-settled" || event.type === "pending-expired" || event.type === "pending-cancelled")) stop();
      });
      followed.add(leave);
    },
    release() { release(); for (const leave of followed) leave(); followed.clear(); },
  };
}

export type PrologueWork = NonNullable<Awaited<ReturnType<typeof bindWork>>>;

const WRITING_TOOLS = new Set(AGENT_TOOLS.filter(tool => tool.writes).map(tool => tool.runtime_name ?? tool.name));

/** Whether a call writes something, by its name and what it is given. An action's own tool is known by its action, not here. */
function callWrites({ toolName, input }: Pick<HookContext, "toolName" | "input">, trustedMcpRead: boolean): boolean {
  if (!toolName || toolName === "surface-act" && typeof input === "object" && input !== null && "do" in input && input.do === "wait") return false;
  return toolName === "surface-act" || toolName.startsWith("mcp:") && !trustedMcpRead || WRITING_TOOLS.has(toolName);
}

/** Whether the runtime would hold this call back in a conversation whose write is unknown: every write and hand-out but what is kept on the task board or said to another conversation. */
export const callIsHeld = (call: Pick<HookContext, "toolName" | "input">, trustedMcpRead: boolean): boolean =>
  callWrites(call, trustedMcpRead) && !(CONVERSATION_HOST_TOOLS as readonly string[]).includes(call.toolName!) && call.toolName !== "session-send";

/** The conversations a step put on a task board goes to, by the board and the sessions it names, or those a letter is for. */
export interface HandedTo { readonly board?: string; readonly sessions: readonly string[] }
export function handedTo({ toolName, input }: Pick<HookContext, "toolName" | "input">): HandedTo | undefined {
  if (toolName !== "session-send" && toolName !== "board-plan" && toolName !== "board-revise") return undefined;
  const { board, nodes, to, recipients } = (typeof input === "string" ? JSON.parse(input) : input ?? {}) as { board?: unknown; nodes?: unknown; to?: unknown; recipients?: unknown };
  if (toolName === "session-send") return { sessions: Array.isArray(recipients) ? recipients.map(String) : [String(to)] };
  const sessions = Array.isArray(nodes) ? nodes.flatMap((node: { session?: unknown } | null) => typeof node?.session === "string" ? [node.session] : []) : [];
  return typeof board === "string" || sessions.length ? { ...(typeof board === "string" ? { board } : {}), sessions } : undefined;
}
