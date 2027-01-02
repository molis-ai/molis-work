import type { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import type { AssistantSendResult, AssistantRequestResult, AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { assistantErrors } from "./assistant-errors.js";
import { storedCharacter } from "./assistant-service-shared.js";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { createHash } from "node:crypto";
import type { ActionView, EffectClass } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionReferenceOfGrant, ALL_AGENTS_SUBJECT_KEY, capability, permissionScopeKey, permissionSubjectOf, subjectKeyOf, type CallPrincipal, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { actionReferenceOf, parseJson } from "@molis-ai/molis-work-plugin-sdk";
import type { RoundAnswers } from "./assistant-round-actions.js";
import { actionKey } from "./change-undos.js";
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

  /** Something is being sent into it right now. */
  takesInput(workId: string): boolean { return this.#permissionInputs.has(workId); }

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

const ACTION_PREFIX = capability.action("");

const PERSON_CALLER: PermissionCaller = { principal: { kind: "human", entry: "workbench" }, project_id: null };

/** The permission an action's key (`actionKey`) names, and back. */
const permissionOf = (key: string): string => {
  const parsed = parseJson<unknown>(key, undefined), [action, provider] = Array.isArray(parsed) ? parsed as unknown[] : [];
  return typeof action === "string" && typeof provider === "string" && provider ? capability.actionOf(provider, action) : capability.action(typeof action === "string" ? action : key);
};
const keyOfPermission = (name: string): string => {
  const reference = actionReferenceOfGrant(name);
  return reference ? actionKey(reference) : name.slice(ACTION_PREFIX.length);
};

/** As the permission service names an action: of its plugin, and whoever offers it. */
const namesOf = (key: string): readonly string[] => { const name = permissionOf(key), reference = actionReferenceOfGrant(name); return reference ? [name, capability.action(reference.capability_id)] : [name]; };

type Answered = ReadonlyMap<string, string>;

/** Whether one of these capabilities is refused to the Assistant there, or to every AI, as the person's answers are stored. */
export const refusedAssistant = (service: Pick<LocalPermissionService, "listGrantsSync">, projectId: string, capabilities: readonly string[]): boolean =>
  [permissionScopeKey(HOME_SCOPE), permissionScopeKey({ kind: "partition", partitionId: projectId })].some(scopeKey => [ASSISTANT_SUBJECT, ALL_AGENTS_SUBJECT_KEY]
    .some(subjectKey => capabilities.some(name => service.listGrantsSync({ scopeKey, subjectKey, capabilityPrefix: name, effect: "deny" }).some(row => row.capability === name))));

/**
 * What the person chose for single actions, kept as the permission service keeps every answer (decision 143): an action turned off for the
 * Assistant is a refusal under it, and one to be asked each time is that answer for every AI, whichever does it (S-agent-undo). Nothing here is
 * a table of its own; `onRevoked` (C-09) ends what was approved before.
 */
export class AssistantActionPolicies {
  readonly #epochs = new Map<string, number>();

  constructor(private readonly resolvePermissions: () => LocalPermissionService) {}

  private service(): LocalPermissionService {
    return this.resolvePermissions();
  }

  close(): void {}

  private grants(service: LocalPermissionService): { disabled: Answered; confirmation: Answered } {
    const answered = (subjectKey: string, effect: "deny" | "ask") => new Map(service.listGrantsSync({ scopeKey: "home", subjectKey, capabilityPrefix: ACTION_PREFIX, effect })
      .map(row => [keyOfPermission(row.capability), row.grantId]));
    return { disabled: answered(ASSISTANT_SUBJECT, "deny"), confirmation: answered(ALL_AGENTS_SUBJECT_KEY, "ask") };
  }

  private actionState(actorId: string, key: string, disabled: Answered, confirmation: Answered) {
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

  /** Whether this AI may make the change without asking, as it can be taken back (S-agent-undo). */
  runsUnasked(view: Omit<ActionView, "availability">, principal: CallPrincipal, projectId: string | null): boolean {
    return this.service().check({
      scope: view.action.scope === "home" || !projectId ? HOME_SCOPE : { kind: "partition", partitionId: projectId }, subject: permissionSubjectOf(principal),
      caller: { principal, project_id: projectId }, capability: capability.action(view.capability_id), provider_id: view.provider.provider_id,
      effect: view.action.effect, by_agent: { undoable: true },
    }).verdict === "allow";
  }

  /**
   * Whether the person refuses the Assistant this action there, or every AI, as their answers are stored. That it cannot be used for the moment (a team that is not
   * reached yet, a plugin that is off) is no such answer, nor is one to be asked each time or one for a single object.
   */
  refused(projectId: string, key: string): boolean { return refusedAssistant(this.service(), projectId, namesOf(key)); }
  /** Whether what was taken back can be this action's there. */
  concerns(taken: { readonly scopeKey: string; readonly capability: string }, projectId: string, key: string): boolean {
    return [permissionScopeKey(HOME_SCOPE), permissionScopeKey({ kind: "partition", partitionId: projectId })].includes(taken.scopeKey as never) && namesOf(key).includes(taken.capability);
  }

  /** For one round of the Assistant in a project. */
  forRound(projectId: string | null): RoundAnswers {
    return {
      asksEachTime: view => this.service().check({
        scope: view.action.scope === "home" || !projectId ? HOME_SCOPE : { kind: "partition", partitionId: projectId },
        subject: permissionSubjectOf({ kind: "assistant" }),
        caller: { principal: { kind: "assistant" }, project_id: projectId },
        capability: capability.action(view.capability_id),
        provider_id: view.provider.provider_id,
        // Probe only explicit `ask` grants (`action:*` and `default:local_write`), preserving unset external/destructive permanent-remember behavior.
        effect: view.action.effect === "local_write" ? "local_write" : "read",
        by_agent: { undoable: true },
      }).verdict === "prompt",
      runsUnasked: view => this.runsUnasked(view, { kind: "assistant" }, projectId),
      hold: (view, includeConfirmation = false) => this.hold("", actionKey(actionReferenceOf(view)), includeConfirmation, {
        projectId: view.action.scope === "home" ? null : projectId,
        effect: view.action.effect,
      }),
    };
  }

  private write(service: LocalPermissionService, key: string, answers: { enabled?: boolean | undefined; confirm?: boolean | undefined }): void {
    const { disabled, confirmation } = this.grants(service), name = permissionOf(key);
    const ops: PermissionSyncOp[] = [];
    if (answers.enabled !== undefined && answers.enabled === disabled.has(key)) {
      ops.push({ kind: "answer", input: { scope: HOME_SCOPE, subjectKey: ASSISTANT_SUBJECT, capability: name, answer: answers.enabled ? null : "deny" } });
    }
    if (answers.confirm !== undefined && answers.confirm !== confirmation.has(key)) {
      ops.push({ kind: "answer", input: { scope: HOME_SCOPE, subjectKey: ALL_AGENTS_SUBJECT_KEY, capability: name, answer: answers.confirm ? "ask" : null } });
    }
    if (!ops.length) return;
    service.applySync(PERSON_CALLER, ops);
    this.#epochs.set(key, (this.#epochs.get(key) ?? 0) + 1);
  }

  /** Both answers belong to this exact action and change together under one CAS check on what is stored now. */
  change(actorId: string, key: string, input: { expected: string; enabled?: boolean; confirm_always?: boolean }, assertCurrent: () => void) {
    const service = this.service(), current = this.read(actorId).forAction(key);
    if (input.expected !== current.expected) throw assistantErrors.conflict("Work permissions changed", { key: "workbench.assistant.error.permissions-changed" }, { current });
    assertCurrent();
    this.write(service, key, { enabled: input.enabled, confirm: input.confirm_always });
    return this.read(actorId).forAction(key);
  }

  /** The Assistant's access to one action. */
  setEnabled(key: string, enabled: boolean): Set<string> {
    const service = this.service();
    this.write(service, key, { enabled });
    return new Set(this.grants(service).disabled.keys());
  }

  /** Whether one action is asked each time. */
  setConfirmAlways(key: string, on: boolean): void { this.write(this.service(), key, { confirm: on }); }

  /** An approval given before the person refused the action, or asked to be asked, does not come back when they change their mind again (C-09). */
  hold(_actorId: string, key: string, includeConfirmation = false, options?: { readonly projectId?: string | null; readonly effect?: EffectClass }): () => void {
    const service = this.service(), epoch = service.revocationEpoch();
    const name = permissionOf(key), reference = actionReferenceOfGrant(name);
    const scopes = [permissionScopeKey(HOME_SCOPE), ...(options?.projectId ? [permissionScopeKey({ kind: "partition", partitionId: options.projectId })] : [])];
    const subjects = [ASSISTANT_SUBJECT, ALL_AGENTS_SUBJECT_KEY];
    const actions: Array<string | { readonly prefix: string }> = reference ? [{ prefix: name.slice(0, -1) }, capability.action(reference.capability_id)] : [name];
    const kind = options?.effect === "local_write" || options?.effect === "external_send" || options?.effect === "destructive" ? capability.byDefault(options.effect) : undefined;
    const revoked = () => scopes.some(scope =>
      subjects.some(subject => actions.some(cap => service.revokedSince(epoch, scope, subject, cap)))
      || (kind !== undefined && service.revokedSince(epoch, scope, ALL_AGENTS_SUBJECT_KEY, kind)));
    const deniedOrAsked = (current: LocalPermissionService): boolean => {
      if (reference && options?.effect) {
        const scope = options.projectId ? { kind: "partition", partitionId: options.projectId } as const : HOME_SCOPE;
        const subject = permissionSubjectOf({ kind: "assistant" }), caller = { principal: { kind: "assistant" as const }, project_id: options.projectId ?? null };
        const check = (effect: EffectClass) => current.check({ scope, subject, caller, capability: capability.action(reference.capability_id), provider_id: reference.provider_id, effect, by_agent: { undoable: true } }).verdict;
        const probe = check(includeConfirmation && options.effect === "local_write" ? "local_write" : "read");
        return probe === "deny" || (includeConfirmation && probe === "prompt") || (kind !== undefined && check(options.effect) === "deny");
      }
      const { disabled, confirmation } = this.grants(current);
      return disabled.has(key) || includeConfirmation && confirmation.has(key);
    };
    return () => {
      const current = this.service();
      if (current !== service || revoked() || deniedOrAsked(current)) {
        throw assistantErrors.action_revoked("Approval predates a permission change", { key: "workbench.assistant.error.approval-outdated" });
      }
    };
  }
}
