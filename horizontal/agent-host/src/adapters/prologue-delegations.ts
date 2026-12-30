import type { GatewayFeedback } from "../gateway-prompts.js";
import { isTerminalEventType, type HookContext, type HookVerdict, type Run } from "@prologue/sdk";
import { LOCAL_PERSON_ACTOR_ID, requireSynchronous, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { permissionScopeKey, subjectKeyOf, type PermissionGrantRecord, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { WorkDelegationPermission } from "../delegations.js";
import {
  DELEGATION_CAPABILITY_PREFIX, WorkDelegationStore, delegationCapability, delegationPermissionSubject, delegationScopeOf, workDelegationKey,
  type WorkDelegationStorage,
} from "../delegations.js";
import { currentDelegation, readDelegationState, type StoredDelegationState } from "../delegations.js";
import { agentErrors } from "../errors.js";
import { CONVERSATION_HOST_TOOLS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { AGENT_TOOLS } from "../tool-catalog.js";
import { GATEWAY_TOOLS, MEMORY_TOOLS, SUGGEST_TOOL_PREFIX } from "../gateway-prompts.js";
import type { PrologueStartInput } from "./prologue-node-kit.js";
import type { SessionIndex } from "./prologue-session-index.js";
import { stopSdkRun } from "./prologue-common.js";

const WRITING_TOOLS = new Set(AGENT_TOOLS.filter(tool => tool.writes).map(tool => tool.runtime_name ?? tool.name));

const personCaller = (projectId: string | null): ActionCallContext => ({
  actor_id: LOCAL_PERSON_ACTOR_ID,
  audience: "user",
  principal: { kind: "human", entry: "workbench" },
  project_id: projectId,
  permissions: [],
});

async function listDelegationGrants(permissions: UnifiedPermissionService, capabilityPrefix: string): Promise<PermissionGrantRecord[]> {
  const found: PermissionGrantRecord[] = [];
  let cursor: string | null = null;
  const reader = personCaller(null);
  do {
    const page = await permissions.listGrants(reader, { capabilityPrefix }, { ...(cursor ? { cursor } : {}), page_size: 200 });
    found.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor);
  return found;
}

function exactGrantFor(rows: readonly PermissionGrantRecord[], cap: string): PermissionGrantRecord | undefined {
  const exact = rows.filter(row => row.capability === cap);
  // Explicit deny always takes precedence over allow (fail-closed, C-09).
  return exact.find(row => row.effect === "deny") ?? exact[0];
}

function readStoredFromGrant(grant: PermissionGrantRecord, expectedKey: string): StoredDelegationState {
  const raw = grant.coverage && typeof grant.coverage === "object" && "state" in grant.coverage ? grant.coverage.state : undefined;
  const value = readDelegationState(raw);
  if (workDelegationKey(value.subject) !== expectedKey) throw agentErrors.delegation_unreadable("Stored delegation version or subject does not match", { key: "common.error.unavailable" });
  return value;
}

function isAutomaticGrant(state: StoredDelegationState): boolean {
  const current = currentDelegation(state);
  return state.lifecycle === "open" && current?.mode === "automatic" && current.revoked_at === null && current.scopes.length > 0;
}

/**
 * UnifiedPermissionService-backed storage for work delegations (batch 113 P3b, Decision 70, P1-05):
 * zero parallel `molis-work-delegation-*` ledger and zero in-memory fallback; every grant and revocation lives in `permission_grants`,
 * permanent by default, with immediate `onRevoked` / `revocationSignal` notification (`C-09`).
 */
export function createPrologueDelegations(permissions: UnifiedPermissionService): WorkDelegationStore {
  if (!permissions) throw agentErrors.delegation_invalid("Delegation storage requires the permission service", { key: "common.error.invalid" });

  const storage: WorkDelegationStorage = {
    async read(id) {
      const cap = delegationCapability(id);
      const rows = await listDelegationGrants(permissions, cap);
      const grant = exactGrantFor(rows, cap);
      return grant ? readStoredFromGrant(grant, id) : undefined;
    },
    async compareAndSet(id, expectedVersion, value, control) {
      const next = readDelegationState(value);
      if (workDelegationKey(next.subject) !== id) throw agentErrors.delegation_unreadable("Delegation key does not match the subject", { key: "common.error.unavailable" });
      const cap = delegationCapability(id);
      const scope = delegationScopeOf(next.subject);
      const subjectKey = subjectKeyOf(delegationPermissionSubject(next.subject));
      const caller = personCaller(next.subject.project_id);
      const automatic = isAutomaticGrant(next);
      await control.beforeEffect();
      await permissions.recordGrant(caller, {
        scope, subjectKey, capability: cap, effect: automatic ? "allow" : "deny", origin: automatic ? "action_as_grant" : "explicit_grant",
        source: "approval_card", coverage: { state: next },
      }, existing => {
        control.assertCurrent();
        const currentVersion = existing ? readStoredFromGrant(existing, id).storage_version : 0;
        if (currentVersion !== expectedVersion) throw agentErrors.delegation_changed("Delegation version changed", { key: "workbench.agent-host.error.permission-changed" });
      });
    },
    async list() {
      const rows = await listDelegationGrants(permissions, DELEGATION_CAPABILITY_PREFIX);
      return [...new Set(rows.map(row => row.capability.slice(DELEGATION_CAPABILITY_PREFIX.length)))];
    },
  };
  return new WorkDelegationStore(storage, Date.now, permissions);
}

/** Hold the original work selection for one round, with a synchronous invalidation even during start. */
export async function bindWorkDelegation(store: WorkDelegationStore, input: PrologueStartInput, owner: SessionIndex["owner"]) {
  if (!input.delegation) return undefined;
  const subject = assertWorkOwner(input.delegation, input.character.id, owner);
  const startControl = {
    beforeEffect: async () => { await input.beforeStart?.(); requireSynchronous(input.assertBeforeStart?.()); },
    assertCurrent: () => { requireSynchronous(input.assertBeforeStart?.()); },
  };
  await store.ensureWork(subject, startControl);
  const permission = await store.permission(subject);
  startControl.assertCurrent(); permission.assertCurrent();
  return createWorkDelegation(store, permission);
}

function assertWorkOwner(delegation: NonNullable<PrologueStartInput["delegation"]>, roleId: string, owner: SessionIndex["owner"]) {
  const { subject, session_owner_id: sessionOwner } = delegation;
  const { executor } = subject;
  if (subject.kind !== "work" || subject.actor_id !== owner.actor_id || sessionOwner !== owner.project_id
    || subject.project_id !== null && subject.project_id !== sessionOwner
    || executor.plugin_id !== owner.plugin_id || executor.install_id !== owner.install_id || (delegation.round_role_id ?? executor.role_id) !== roleId) {
    throw agentErrors.delegation_invalid("Delegation does not match the original session and role", { key: "common.error.invalid" });
  }
  return subject;
}

/** An explicit child continuation takes the current original Work permission; it cannot create or reopen a grant. */
export async function bindExistingWorkDelegation(store: WorkDelegationStore, delegation: PrologueStartInput["delegation"], roleId: string, owner: SessionIndex["owner"]) {
  if (!delegation) return undefined;
  const subject = assertWorkOwner(delegation, roleId, owner);
  const permission = await store.permission(subject);
  permission.assertCurrent();
  return createWorkDelegation(store, permission);
}

function createWorkDelegation(store: WorkDelegationStore, permission: WorkDelegationPermission) {
  const workKey = workDelegationKey(permission.subject);
  const ongoingKey = workDelegationKey({ kind: "ongoing", actor_id: permission.subject.actor_id,
    project_id: permission.subject.project_id, executor: permission.subject.executor });
  // `ended`: the person ended the work (its stop); `withdrawn`: its permission changed or was revoked. Only the first lets a
  // stopped round still record its step's end (S-subtask-stop-record).
  const active = new Set<Run>();
  const tracked = new WeakSet<Run>();
  let invalidated = false, ended = false, withdrawn = false;
  const done = new AbortController();
  const track = (run: Run, suspendOnInput: boolean) => {
    if (done.signal.aborted || tracked.has(run)) return;
    tracked.add(run);
    active.add(run);
    const openInputs = new Set<string>();
    const openApprovals = new Set<string>();
    let settled = false, unsub: (() => void) | undefined;
    const drop = () => {
      if (settled) return;
      settled = true;
      openInputs.clear();
      openApprovals.clear();
      active.delete(run);
      done.signal.removeEventListener("abort", drop);
      if (unsub) {
        const off = unsub;
        unsub = undefined;
        queueMicrotask(off);
      }
    };
    done.signal.addEventListener("abort", drop, { once: true });
    unsub = run.subscribe(event => {
      if (settled) return;
      if (suspendOnInput) {
        if (event.type === "awaiting-approval") {
          openApprovals.add(event.pendingRef.id);
          active.add(run);
        } else if (event.type === "awaiting-input" && event.kind !== "effect-approval") {
          openInputs.add(event.pendingRef.id);
          if (openApprovals.size === 0) active.delete(run);
        } else if (event.type === "pending-settled" || event.type === "pending-expired" || event.type === "pending-cancelled") {
          const hadInput = openInputs.delete(event.pendingRef.id);
          const hadApproval = openApprovals.delete(event.pendingRef.id);
          if (hadInput || hadApproval) {
            if (openInputs.size === 0 || openApprovals.size > 0) {
              if (invalidated) void stopSdkRun(run).catch(() => undefined);
              else active.add(run);
            } else {
              active.delete(run);
            }
          }
        }
      }
      if (isTerminalEventType(event.type)) drop();
    });
    if (settled && unsub) {
      const off = unsub;
      unsub = undefined;
      off();
    }
  };
  const assertCurrent = () => {
    if (invalidated) throw agentErrors.delegation_changed("Work permissions changed after delegation", { key: "workbench.agent-host.error.restart-permission-changed" });
    permission.assertCurrent();
  };
  const release = store.subscribe(change => {
    const key = workDelegationKey(change.subject);
    if (key !== workKey && key !== ongoingKey) return;
    invalidated = true;
    if (change.reason === "ending") ended = true; else withdrawn = true;
    const targets = [...active];
    return targets.length && change.reason === "selection" ? { settle: async () => { await Promise.all(targets.map(run => stopSdkRun(run))); } } : undefined;
  });
  if (store.permissions) {
    const scopeKey = permissionScopeKey(delegationScopeOf(permission.subject));
    const subjectKey = subjectKeyOf(delegationPermissionSubject(permission.subject));
    const onAbort = () => {
      invalidated = true; withdrawn = true;
      for (const run of [...active]) void stopSdkRun(run).catch(() => undefined);
    };
    for (const key of [workKey, ongoingKey]) {
      const signal = store.permissions.revocationSignal({ scopeKey, subjectKey, capability: delegationCapability(key) }, done.signal);
      signal.addEventListener("abort", onAbort, { once: true });
    }
  }
  return { store, permission, assertCurrent,
    /** The person ended this work, and nothing withdrew or changed its permission (S-subtask-stop-record). */
    endedByPerson: () => ended && !withdrawn,
    accept(run: Run) { assertCurrent(); track(run, false); },
    /**
     * Track an admitted helper run sharing this work's delegation so revoking or narrowing stops actively running
     * (and approval-waiting) helpers immediately while keeping open `ask-user` questions intact until settled.
     */
    follow(run: Run) { if (invalidated) { void stopSdkRun(run).catch(() => undefined); return; } track(run, true); },
    release() { active.clear(); done.abort(); release(); },
  };
}

export type PrologueWorkDelegation = NonNullable<Awaited<ReturnType<typeof bindWorkDelegation>>>;

export function actionWorkVerdict(work: PrologueWorkDelegation | undefined, feedback: GatewayFeedback): HookVerdict | undefined {
  if (!work || work.permission.mode === "original") return;
  work.assertCurrent();
  // A review is a policy decision. Only a denial sends explanatory text back to the model.
  return work.permission.mode === "read-only" ? { kind: "deny", why: feedback("workReadOnly") } : { kind: "ask" };
}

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

export function workToolVerdict(work: PrologueWorkDelegation | undefined, { toolName, input }: HookContext, feedback: GatewayFeedback, trustedMcpRead = false): HookVerdict | undefined {
  if (!work || work.permission.mode === "original" || !toolName) return;
  work.assertCurrent();
  if (work.permission.mode === "read-only" && (toolName === "board-wait" || toolName === GATEWAY_TOOLS.suggest || toolName === MEMORY_TOOLS.propose || toolName.startsWith(SUGGEST_TOOL_PREFIX))) {
    return { kind: "deny", why: feedback("workSuggest") };
  }
  if (toolName === GATEWAY_TOOLS.direct) return { kind: "deny", why: feedback("directDenied") };
  if (toolName === "command-input" || toolName === "start-command" && typeof input === "object" && input !== null && "interactive" in input && input.interactive === true) {
    return { kind: "deny", why: feedback("nonInteractive") };
  }
  if (!callWrites({ toolName, input }, trustedMcpRead) || toolName === MEMORY_TOOLS.remember && work.permission.mode !== "read-only") return;
  return actionWorkVerdict(work, feedback);
}
