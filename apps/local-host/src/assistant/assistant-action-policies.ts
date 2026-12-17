import { createHash } from "node:crypto";
import { subjectKeyOf, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { LocalPermissionService, PermissionSyncOp } from "@molis-ai/molis-work-service-permissions";
import { assistantErrors } from "./assistant-errors.js";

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

  read(actorId: string) {
    const { disabled, confirmation } = this.grants(this.service());
    return {
      disabled: new Set(disabled.keys()),
      confirmation: new Set(confirmation.keys()),
      forAction: (key: string) => ({
        enabled: !disabled.has(key),
        confirm_always: confirmation.has(key),
        expected: createHash("sha256")
          .update(JSON.stringify([actorId, key, disabled.get(key) ?? "", confirmation.get(key) ?? "", this.#epochs.get(key) ?? 0]))
          .digest("hex"),
      }),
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

  /** Both switches belong to this exact action and change atomically under one CAS check on the current permission grants. */
  change(actorId: string, key: string, input: { expected: string; enabled?: boolean; confirm_always?: boolean }, assertCurrent: () => void) {
    const service = this.service();
    const { disabled, confirmation } = this.grants(service);
    const current = {
      enabled: !disabled.has(key),
      confirm_always: confirmation.has(key),
      expected: createHash("sha256")
        .update(JSON.stringify([actorId, key, disabled.get(key) ?? "", confirmation.get(key) ?? "", this.#epochs.get(key) ?? 0]))
        .digest("hex"),
    };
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
    const currentlyEnabled = !disabled.has(key);
    if (enabled !== currentlyEnabled) {
      const op = this.buildToggleOp(assistantDisabledCapability(key), disabled.get(key), !enabled);
      if (op) service.applySync(PERSON_CALLER, [op]);
      this.#epochs.set(key, (this.#epochs.get(key) ?? 0) + 1);
    }
    return new Set(this.grants(service).disabled.keys());
  }

  /** Direct toggle for requiring confirmation on a reversible action (`on: true` stores an explicit deny and fires `onRevoked` C-09). */
  setConfirmAlways(key: string, on: boolean): void {
    const service = this.service();
    const { confirmation } = this.grants(service);
    if (on !== confirmation.has(key)) {
      const op = this.buildToggleOp(assistantConfirmCapability(key), confirmation.get(key), on);
      if (op) service.applySync(PERSON_CALLER, [op]);
      this.#epochs.set(key, (this.#epochs.get(key) ?? 0) + 1);
    }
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
