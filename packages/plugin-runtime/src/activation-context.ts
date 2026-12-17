import { platformRefusal } from "./plugin-refusal-door.js";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginDefinition, PluginExecutor, PluginInstanceRecord, PluginRuntimeApi, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { beginPluginActivation, endPluginActivation, outsidePluginAction, requirePluginPermission } from "./action-scope.js";

/**
 * The Host's one answer to whether a plugin may use a platform service (batch 113 P3): its permission service, asked with `service:<permission>`
 * and the effect the Host's service table gives it. Read live on every use, so a disable or a revoke holds from the next call (C-09).
 */
export type PluginServicePermits = (record: Pick<PluginInstanceRecord, "plugin_id" | "install_id" | "grants">, permission: string, use?: PluginServiceUse) => boolean;

/**
 * How a service is being used. `read`: a pure read of a service otherwise held for running or sending (whether an account is connected,
 * the public-feed vocabulary), asked of the permission service as a read: the space's default serves an enabled plugin, the person's
 * explicit refusal still refuses (总规范 §5.9 统筹口径二十四). What runs a program or sends out is never asked this way.
 */
export interface PluginServiceUse { readonly read?: true }

export const missingGrant = (permission: string) => platformRefusal(
  pluginErrors.grant_denied(`Plugin lacks the ${permission} grant`, { key: "workbench.plugin-runtime.error.permission-required" }),
);

/** Each activation's read-only check, for the platform's own gates (`requirePluginReadGrant`); a plugin's code is never handed it. */
const readChecks = new WeakMap<PluginStartContext, (permission: string) => void>();
/** Each activation's live answer to whether it holds a permission, for the platform's own callers (`pluginHoldsNow`). */
const holdChecks = new WeakMap<PluginStartContext, (permission: string) => boolean>();

/**
 * Whether this activation holds `permission` now: the Host's permission service answers (its `servicePermits`, perm-11b), and an ended
 * activation holds nothing. `context.grants` is only what the installation was installed with (its Manifest's declarations), never the
 * answer. A context no Runtime made (a test's hand-built one) answers from its own list.
 */
export function pluginHoldsNow(context: PluginStartContext, permission: string): boolean {
  const check = holdChecks.get(context);
  return check ? check(permission) : context.grants.includes(permission);
}

/** A pure read of a held service by this activation, as `PluginServiceUse.read` says; refuses like `requireGrant`. */
export function requirePluginReadGrant(context: PluginStartContext, permission: string): void {
  const check = readChecks.get(context);
  if (check) check(permission); else context.requireGrant(permission);
}

/**
 * Every activation owns a fresh grant snapshot and revocation cell, including Home activations. Whether a service may be used is the Host's
 * `permits`; a Runtime given none (a test's bare Runtime) answers from the grants the installation held when it started. Revoking it ends
 * the calls it has under way (`endPluginActivation`), whatever stops it: switched off, uninstalled, its Home or project closing, or a failed
 * start taken back.
 */
export function createActivationContext(record: PluginInstanceRecord, definition: PluginDefinition, providerId: string, hostStartedAt?: string, permits?: PluginServicePermits) {
  let active = true;
  const grants = Object.freeze([...record.grants]);
  const holds = (permission: string, use?: PluginServiceUse) => permits ? permits(record, permission, use) : grants.includes(permission);
  const context: PluginStartContext = Object.freeze({
    install_id: record.install_id,
    installation_generation: record.installation_generation,
    provider_id: providerId,
    plugin_id: record.plugin_id,
    deployment: record.deployment,
    ...(hostStartedAt ? { host_started_at: hostStartedAt } : {}),
    grants,
    requireGrant(permission: string) {
      if (!active || !holds(permission)) {
        throw missingGrant(permission);
      }
      requirePluginPermission(context, permission, () => undefined);
    },
  });
  holdChecks.set(context, permission => active && holds(permission));
  readChecks.set(context, permission => {
    if (!active || !holds(permission, { read: true })) throw missingGrant(permission);
  });
  beginPluginActivation(context, record.plugin_id);
  return { context, definition, capturePermission(permission: string) {
    if (!active || !holds(permission)) throw missingGrant(permission);
    return () => {
      if (!active || !holds(permission)) throw missingGrant(permission);
    };
  }, revoke() { active = false; endPluginActivation(context); }, revoked() { return !active; } };
}

/** A refusal from `beforeEffect` or `assertCurrent` keeps its original reason through cleanup and cannot become a crash. */
export function captureStartControl(control: Parameters<PluginRuntimeApi["start"]>[1]) {
  const check = control?.beforeEffect;
  const checkCurrent = control?.assertCurrent;
  if (!check && !checkCurrent) return control;
  let refused: { error: unknown } | undefined;
  return {
    ...(check ? {
      async beforeEffect() {
        if (refused) throw refused.error;
        try { await check(); } catch (error) { refused = { error }; throw error; }
      },
    } : {}),
    assertCurrent() {
      if (refused) throw refused.error;
      try { checkCurrent?.(); } catch (error) { refused = { error }; throw error; }
    },
  };
}

/** Lets an activation go with the definition and context it started with. Its own cleanup failing is not the caller's failure. */
export async function stopActivation(activation: { context: PluginStartContext; definition: PluginDefinition } | undefined, executor: PluginExecutor): Promise<void> {
  if (activation) await Promise.allSettled([(async () => outsidePluginAction(() => executor.stop(activation.definition, activation.context)))()]);
}

/** The activation's own cleanup cannot replace the refusal that ended it. */
export async function releaseRejectedActivation(activation: { context: PluginStartContext; definition: PluginDefinition } | undefined,
  executor: PluginExecutor, refusal: unknown): Promise<never> {
  await stopActivation(activation, executor);
  throw refusal;
}

/**
 * A stop that finds no installation record (deleted under the Runtime) still lets go of the instance this process activated: authority
 * withdrawn first, then the executor's stop with the definition and context it started with. Nothing can be recorded, so the missing
 * record is the stop's failure, also when the stop hook throws (T-124).
 */
export async function releaseUnrecorded(activation: { context: PluginStartContext; definition: PluginDefinition } | undefined, executor: PluginExecutor, revoke: () => void): Promise<never> {
  revoke();
  // A failing stop hook has nothing left to mark crashed: the missing record is the failure reported either way.
  // The contract only says the hook returns a promise; an executor may throw before it does, and that must not escape the letting-go step.
  return await releaseRejectedActivation(activation, executor, pluginErrors.definition_missing("Plugin installation not found", { key: "workbench.plugin-runtime.error.not-installed" }));
}
