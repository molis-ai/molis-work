import type { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import type { AssistantSendResult, AssistantRequestResult, AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { assistantErrors } from "./assistant-errors.js";
import { storedCharacter } from "./assistant-service-shared.js";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { createHash } from "node:crypto";
import { subjectKeyOf, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { LocalPermissionService, PermissionSyncOp } from "@molis-ai/molis-work-service-permissions";

type DatabaseSync = ReturnType<typeof openHomeSqliteDatabase>;

function storedResult(body: string): AssistantRequestResult {
  const result = JSON.parse(body) as AssistantRequestResult;
  const { character: kept, ...work } = result.work, character = storedCharacter(kept);
  return { ...result, work: { ...work, ...(character ? { character } : {}) } };
}

/** The existing Send ledger: claiming writes; checking never creates or repeats a Send. */
export class AssistantRequests {
  /** Those a conversation is being opened for here now. One that is claimed and not among them was cut off (`openHostedWork`). */
  readonly opening = new Set<string>();
  constructor(private readonly db: DatabaseSync, private readonly now: () => Date) {}
  read(actorId: string, requestId: string): { state: "unknown" | "not-sent" } | { state: "sent"; result: AssistantRequestResult } {
    const row = this.db.prepare("SELECT state, result FROM assistant_requests WHERE actor_id=? AND request_id=?").get(actorId, requestId) as { state: string; result: string | null } | undefined;
    if (!row || row.state === "not-sent") return { state: "not-sent" };
    return row.state === "done" && row.result ? { state: "sent", result: storedResult(row.result) } : { state: "unknown" };
  }
  /**
   * Claim one Send. A repeat of a finished Send returns its outcome; a repeat while the first is still in flight is
   * refused rather than run twice. A Send that failed before it did anything is released so it can be tried again.
   */
  claimRequest(actorId: string, requestId: string, workId?: string): { claimed: true } | { claimed: false; result: AssistantSendResult } {
    const claim = this.claim(actorId, requestId, workId);
    return claim.claimed ? claim : { claimed: false, result: { ...claim.result as AssistantSendResult, outcome: "repeated" } };
  }

  claimControl(actorId: string, requestId: string, workId: string, operation: "stopped" | "taken-back", runId: string): boolean {
    const claim = this.claim(actorId, requestId, workId, operation);
    if (!claim.claimed && claim.result.run_id !== runId) throw assistantErrors.conflict("The request belongs to another attempt", { key: "workbench.assistant-send.other-request" });
    return claim.claimed;
  }

  /** Keep the original run until its lifetime can close. A refusal is already
   * conclusive for the command, even if that run is still working. */
  recordStop(actorId: string, requestId: string, workId: string, state: "not-sent" | "stopping", run: AgentRunRef, epoch?: string): void {
    const result = state === "stopping" || epoch ? JSON.stringify({ run: { run_id: run.run_id, session_id: run.session_id }, epoch }) : null;
    this.db.prepare("UPDATE assistant_requests SET state=?, result=? WHERE actor_id=? AND request_id=? AND work_id=? AND state='pending'")
      .run(state, result, actorId, requestId, workId);
  }

  pendingStops(actorId: string, workId: string) {
    const rows = this.db.prepare("SELECT request_id, state, result FROM assistant_requests WHERE actor_id=? AND work_id=? AND state IN ('stopping','not-sent') AND result IS NOT NULL")
      .all(actorId, workId) as { request_id: string; state: string; result: string }[];
    return rows.map(row => ({ request_id: row.request_id, accepted: row.state === "stopping", ...JSON.parse(row.result) as { run: AgentRunRef; epoch?: string } }));
  }

  finishRefusedStop(actorId: string, requestId: string): void {
    this.db.prepare("UPDATE assistant_requests SET result=NULL WHERE actor_id=? AND request_id=? AND state='not-sent'").run(actorId, requestId);
  }

  claimQuestion(actorId: string, requestId: string, workId: string, question: NonNullable<AssistantSendResult["question_request"]>): { claimed: true } | { claimed: false; result: AssistantSendResult } {
    const claim = this.claim(actorId, requestId, workId, undefined, question.operation);
    if (claim.claimed) return claim;
    const result = claim.result as AssistantSendResult;
    if (result.question_request?.fingerprint !== question.fingerprint) throw assistantErrors.conflict("The original question request has different input", { key: "workbench.assistant-send.other-request" });
    return { claimed: false, result };
  }

  private claim(actorId: string, requestId: string, workId: string | undefined, control?: "stopped" | "taken-back", question?: "answer" | "resume-answer"): { claimed: true } | { claimed: false; result: AssistantRequestResult } {
    if (!/^[A-Za-z0-9-]{8,80}$/.test(requestId)) throw assistantErrors.conflict("Invalid request identifier", { key: "common.error.invalid" });
    const inserted = this.db.prepare("INSERT OR IGNORE INTO assistant_requests(actor_id,request_id,work_id,state,created_at) VALUES (?,?,?,'pending',?)")
      .run(actorId, requestId, workId ?? null, this.now().toISOString()).changes;
    if (inserted) return { claimed: true };
    const row = this.db.prepare("SELECT state, result, work_id FROM assistant_requests WHERE actor_id=? AND request_id=?").get(actorId, requestId) as { state: string; result: string | null; work_id: string | null };
    if (workId !== undefined && row.work_id !== workId) throw assistantErrors.conflict("The request belongs to another Work", { key: "workbench.assistant-send.other-request" });
    if (row.state === "not-sent") throw assistantErrors.state("This stop never reached its executor", { key: "common.conversation.action-failed" }, { control_accepted: false });
    if (row.state !== "done" || !row.result) throw assistantErrors.pending_request("The original request is unconfirmed; it was not repeated", { key: "workbench.assistant.error.pending-request" });
    const result = storedResult(row.result);
    const previous = result.outcome === "stopped" || result.outcome === "taken-back" ? result.outcome : undefined;
    const previousQuestion = "question_request" in result ? result.question_request?.operation : undefined;
    if (previous !== control || previousQuestion !== question)
      throw assistantErrors.conflict("The request belongs to another operation", { key: "workbench.assistant-send.other-request" });
    return { claimed: false, result };
  }

  /** Candidate identities only; acceptance and author still come from the original input owner. */
  forWork(actorId: string, workId: string): readonly string[] {
    return (this.db.prepare("SELECT request_id FROM assistant_requests WHERE actor_id=? AND work_id=? ORDER BY created_at, request_id").all(actorId, workId) as { request_id: string }[]).map(row => row.request_id);
  }

  workOf(actorId: string, requestId: string): string | null | undefined {
    return (this.db.prepare("SELECT work_id FROM assistant_requests WHERE actor_id=? AND request_id=?").get(actorId, requestId) as { work_id: string | null } | undefined)?.work_id;
  }

  bindWork(actorId: string, requestId: string, workId: string): void {
    this.db.prepare("UPDATE assistant_requests SET work_id=? WHERE actor_id=? AND request_id=? AND state='pending' AND work_id IS NULL").run(workId, actorId, requestId);
    if (this.workOf(actorId, requestId) !== workId) throw assistantErrors.conflict("The request belongs to another Work", { key: "workbench.assistant-send.other-request" });
  }

  finishRequest(actorId: string, requestId: string, result: AssistantRequestResult): void {
    this.db.prepare("UPDATE assistant_requests SET state='done', work_id=?, result=? WHERE actor_id=? AND request_id=?")
      .run(result.work.work_id, JSON.stringify(result), actorId, requestId);
  }

  releaseRequest(actorId: string, requestId: string): void {
    this.db.prepare("DELETE FROM assistant_requests WHERE actor_id=? AND request_id=? AND state='pending'").run(actorId, requestId);
  }
}

interface HeldInput {
  current: boolean;
  question?: { run_id: string; pending_id: string; pending_revision?: number };
}

/** Active work input and lifecycle checks in the serving Assistant instance. */
export class AssistantPermissionTransitions {
  readonly #permissionTransitions = new Map<string, Set<{ kind: "exclusive" | "archive" | "restore"; root: string }>>();
  readonly #permissionInputs = new Map<string, Set<HeldInput>>();

  /** A restore may answer an archive of the same root, while both still fence new work input and authorization. */
  holdWorkPermissions(workIds: readonly [string, ...string[]], invalidatesInput = true, kind: "exclusive" | "archive" | "restore" = "exclusive"): () => void {
    const operation = { kind, root: workIds[0] };
    for (const id of workIds) {
      const active = this.#permissionTransitions.get(id);
      if (active && !(kind === "restore" && [...active].every(entry => entry.kind === "archive" && entry.root === operation.root))) {
        this.assertWorkPermissionTransitionFree(id);
      }
    }
    for (const id of workIds) {
      const active = this.#permissionTransitions.get(id) ?? new Set();
      active.add(operation); this.#permissionTransitions.set(id, active);
      if (invalidatesInput) for (const input of this.#permissionInputs.get(id) ?? []) input.current = false;
    }
    return () => { for (const id of workIds) {
      const active = this.#permissionTransitions.get(id);
      active?.delete(operation);
      if (!active?.size) this.#permissionTransitions.delete(id);
    } };
  }

  /** Capture before any external read, so a late input cannot acquire a replacement work lifetime. */
  holdWorkInput(workId: string) {
    this.assertWorkPermissionTransitionFree(workId);
    const group = this.#permissionInputs.get(workId) ?? new Set<HeldInput>(), input: HeldInput = { current: true };
    group.add(input); this.#permissionInputs.set(workId, group);
    return {
      assertCurrent: () => {
        this.assertWorkPermissionTransitionFree(workId);
        if (!input.current) throw assistantErrors.state("Work permissions changed", { key: "workbench.assistant.error.permissions-changed" });
      },
      answering: (run_id: string, pending_id: string, pending_revision?: number) => { input.question = { run_id, pending_id, pending_revision }; },
      release: () => { input.current = false; group.delete(input); if (!group.size) this.#permissionInputs.delete(workId); },
    };
  }

  /** While an answer settles, the original question may already be absent from the runtime's open list. */
  isAnswering(workId: string, run: string, pending: unknown, revision: unknown): boolean {
    for (const { current, question } of this.#permissionInputs.get(workId) ?? []) {
      if (current && question?.run_id === run && question.pending_id === pending && question.pending_revision === revision) return true;
    }
    return false;
  }

  assertWorkPermissionTransitionFree(workId: string): void {
    if (this.#permissionTransitions.has(workId)) throw assistantErrors.state("Work lifecycle transition in progress", { key: "workbench.assistant.error.transition" });
  }

  isArchiving(workId: string): boolean {
    return [...this.#permissionTransitions.get(workId) ?? []].some(entry => entry.kind === "archive");
  }
}

export interface ObservedWorkStates {
  of(actorId: string, workId: string): AssistantWorkState | null;
  since(actorId: string, workId: string): string | null;
  set(actorId: string, workId: string, state: AssistantWorkState): void;
}

/** The state the Host last saw each work in, kept apart from the work, so noticing never conflicts with the person's edits. */
export function createObservedWorkStates(db: DatabaseSync, now: () => Date): ObservedWorkStates {
  return {
    of(actorId: string, workId: string): AssistantWorkState | null {
      const row = db.prepare("SELECT state FROM assistant_observed WHERE actor_id=? AND work_id=?").get(actorId, workId);
      return row ? String(row.state) as AssistantWorkState : null;
    },

    /** When it came to the state last seen: renaming or filing the work does not move it. */
    since(actorId: string, workId: string): string | null {
      const row = db.prepare("SELECT seen_at FROM assistant_observed WHERE actor_id=? AND work_id=?").get(actorId, workId);
      return row ? String(row.seen_at) : null;
    },

    /** A state that differs from the last one seen is news to the page's 「等你」 (WLN-27). */
    set(actorId: string, workId: string, state: AssistantWorkState): void {
      const changed = db.prepare("INSERT INTO assistant_observed(actor_id,work_id,state,seen_at) VALUES (?,?,?,?) ON CONFLICT(actor_id,work_id) DO UPDATE SET state=excluded.state, seen_at=excluded.seen_at WHERE state <> excluded.state").run(actorId, workId, state, now().toISOString()).changes;
      if (changed) attentionChanged(null);
    },
  };
}

const HOME_SCOPE = { kind: "home" } as const;

const ASSISTANT_SUBJECT = subjectKeyOf({ kind: "assistant" });

const DISABLED_PREFIX = "assistant:disabled:";

const CONFIRM_PREFIX = "assistant:confirm:";

const PERSON_CALLER: PermissionCaller = { principal: { kind: "human", entry: "workbench" }, project_id: null };

/** Capability key stored in `UnifiedPermissionService` (`effect: "deny"`) when the person turns an action off for the Assistant. */
export const assistantDisabledCapability = (actionKey: string): string => `${DISABLED_PREFIX}${actionKey}`;

/** Capability key stored in `UnifiedPermissionService` (`effect: "deny"`) when the person requires per-call confirmation for a reversible action. */
export const assistantConfirmCapability = (actionKey: string): string => `${CONFIRM_PREFIX}${actionKey}`;

/**
 * Per-action Assistant access and confirmation switches backed solely by `UnifiedPermissionService`
 * (`permission_grants`, scope `home`, subject `assistant`) with `onRevoked` (C-09) invalidation fences.
 * Zero parallel policy tables or `assistant_settings` rows (Batch 113 P3b).
 */
export class AssistantActionPolicies {
  readonly #revocations = new Map<string, number>();
  readonly #epochs = new Map<string, number>();
  #subscribedTo: LocalPermissionService | undefined;
  #unsubscribe: (() => void) | undefined;

  constructor(private readonly resolvePermissions: () => LocalPermissionService) {}

  private service(): LocalPermissionService {
    const current = this.resolvePermissions();
    if (this.#subscribedTo !== current) {
      this.#unsubscribe?.();
      this.#subscribedTo = current;
      this.#unsubscribe = current.onRevoked(event => {
        if (event.scopeKey !== "home" || event.subjectKey !== ASSISTANT_SUBJECT) return;
        if (!event.capability.startsWith(DISABLED_PREFIX) && !event.capability.startsWith(CONFIRM_PREFIX)) return;
        this.#revocations.set(event.capability, (this.#revocations.get(event.capability) ?? 0) + 1);
      });
    }
    return current;
  }

  close(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    this.#subscribedTo = undefined;
  }

  private grants(service: LocalPermissionService) {
    const disabled = new Map<string, string>();
    const confirmation = new Map<string, string>();
    for (const row of service.listGrantsSync({ scopeKey: "home", subjectKey: ASSISTANT_SUBJECT, effect: "deny" })) {
      if (row.capability.startsWith(DISABLED_PREFIX)) disabled.set(row.capability.slice(DISABLED_PREFIX.length), row.grantId);
      else if (row.capability.startsWith(CONFIRM_PREFIX)) confirmation.set(row.capability.slice(CONFIRM_PREFIX.length), row.grantId);
    }
    return { disabled, confirmation };
  }

  private actionState(actorId: string, key: string, disabled: ReadonlyMap<string, string>, confirmation: ReadonlyMap<string, string>) {
    return {
      enabled: !disabled.has(key),
      confirm_always: confirmation.has(key),
      expected: createHash("sha256")
        .update(JSON.stringify([actorId, key, disabled.get(key) ?? "", confirmation.get(key) ?? "", this.#epochs.get(key) ?? 0]))
        .digest("hex"),
    };
  }

  read(actorId: string) {
    const { disabled, confirmation } = this.grants(this.service());
    return {
      disabled: new Set(disabled.keys()),
      confirmation: new Set(confirmation.keys()),
      forAction: (key: string) => this.actionState(actorId, key, disabled, confirmation),
    };
  }

  private buildToggleOp(capability: string, existingDenyId: string | undefined, deny: boolean): PermissionSyncOp | undefined {
    if (deny) {
      if (!existingDenyId) return { kind: "toggle", input: { scope: HOME_SCOPE, subjectKey: ASSISTANT_SUBJECT, capability, enabled: false } };
    } else if (existingDenyId) {
      return { kind: "revoke", grantId: existingDenyId };
    }
    return undefined;
  }

  private applyToggle(service: LocalPermissionService, key: string, capability: string, existingDenyId: string | undefined, deny: boolean): void {
    const op = this.buildToggleOp(capability, existingDenyId, deny);
    if (op) service.applySync(PERSON_CALLER, [op]);
    this.#epochs.set(key, (this.#epochs.get(key) ?? 0) + 1);
  }

  /** Both switches belong to this exact action and change atomically under one CAS check on the current permission grants. */
  change(actorId: string, key: string, input: { expected: string; enabled?: boolean; confirm_always?: boolean }, assertCurrent: () => void) {
    const service = this.service();
    const { disabled, confirmation } = this.grants(service);
    const current = this.actionState(actorId, key, disabled, confirmation);
    if (input.expected !== current.expected) throw assistantErrors.conflict("Work permissions changed", { key: "workbench.assistant.error.permissions-changed" }, { current });
    const enabled = input.enabled ?? current.enabled, confirm = input.confirm_always ?? current.confirm_always;
    assertCurrent();
    const ops: PermissionSyncOp[] = [];
    if (enabled !== current.enabled) {
      const op = this.buildToggleOp(assistantDisabledCapability(key), disabled.get(key), !enabled);
      if (op) ops.push(op);
    }
    if (confirm !== current.confirm_always) {
      const op = this.buildToggleOp(assistantConfirmCapability(key), confirmation.get(key), confirm);
      if (op) ops.push(op);
    }
    if (ops.length > 0) {
      service.applySync(PERSON_CALLER, ops);
      this.#epochs.set(key, (this.#epochs.get(key) ?? 0) + 1);
    }
    return this.read(actorId).forAction(key);
  }

  /** Direct toggle for the Assistant's access to one action (`enabled: false` stores an explicit deny and fires `onRevoked` C-09). */
  setEnabled(key: string, enabled: boolean): Set<string> {
    const service = this.service();
    const { disabled } = this.grants(service);
    if (enabled !== !disabled.has(key)) this.applyToggle(service, key, assistantDisabledCapability(key), disabled.get(key), !enabled);
    return new Set(this.grants(service).disabled.keys());
  }

  /** Direct toggle for requiring confirmation on a reversible action (`on: true` stores an explicit deny and fires `onRevoked` C-09). */
  setConfirmAlways(key: string, on: boolean): void {
    const service = this.service();
    const { confirmation } = this.grants(service);
    if (on !== confirmation.has(key)) this.applyToggle(service, key, assistantConfirmCapability(key), confirmation.get(key), on);
  }

  /** An old action approval remains revoked via `UnifiedPermissionService.onRevoked` even if turned back on later (C-09). */
  hold(_actorId: string, key: string, includeConfirmation = false): () => void {
    this.service();
    const accessCap = assistantDisabledCapability(key), confirmCap = assistantConfirmCapability(key);
    const accessBefore = this.#revocations.get(accessCap) ?? 0;
    const confirmBefore = this.#revocations.get(confirmCap) ?? 0;
    return () => {
      const current = this.service();
      const accessChanged = (this.#revocations.get(accessCap) ?? 0) !== accessBefore;
      const confirmChanged = includeConfirmation && (this.#revocations.get(confirmCap) ?? 0) !== confirmBefore;
      const disabledNow = current.listGrantsSync({ scopeKey: "home", subjectKey: ASSISTANT_SUBJECT, capabilityPrefix: accessCap, effect: "deny" })
        .some(row => row.capability === accessCap);
      const confirmNow = includeConfirmation && current.listGrantsSync({ scopeKey: "home", subjectKey: ASSISTANT_SUBJECT, capabilityPrefix: confirmCap, effect: "deny" })
        .some(row => row.capability === confirmCap);
      if (accessChanged || confirmChanged || disabledNow || confirmNow) {
        throw assistantErrors.action_revoked("Approval predates a permission change", { key: "workbench.assistant.error.approval-outdated" });
      }
    };
  }
}
