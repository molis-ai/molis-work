import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_EVIDENCE_COLLECT_PERMISSION, type PluginEvidenceClient, type PluginEvidenceRelease } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { assertCapturedPluginActionCurrent, currentPluginInvocation, pluginInvocationReadOnly, pluginSceneEffectPassed } from "@molis-ai/molis-work-plugin-runtime";
import { createEvidenceContentStore, openEvidenceLedger, runWithMolisWorkHome, type EvidenceContentStore, type EvidenceHolder, type EvidenceLedger } from "@molis-ai/molis-work-storage";

const refsOf = (value: readonly string[], what: string): string[] => {
  if (!Array.isArray(value) || !value.every(ref => typeof ref === "string")) {
    throw new ActionError("actions.input_invalid", `Evidence ${what} requires an array of content references`, { text_key: "common.error.invalid" });
  }
  return value;
};

/**
 * `services.evidence` (specs/unified-partition-plugins §5, S-98, batch 109; SLIM-05 in packages/storage home.db): the platform's evidence ledger for one
 * instance of a plugin the Host runs itself, in one partition; each call asks the permission service for `evidence:collect` (batch 113 P3). The holder is the
 * partition and installation the Host started the instance for, plus the key the plugin names; the plugin never names the partition or
 * the installation, so it reaches only its own holds.
 *
 * A hold may come from an action, a scene callback, a kept job, or outside an action scope (such as `start` or a timer) while the
 * instance is active and holds `evidence:collect`. Giving holds back deletes bodies, so a release or a reclaim runs only inside the
 * plugin's own running action that declares `evidence:collect`, never read-only, never another instance's, and the instance must hold
 * the permission on every call. Collection itself is the ledger's decision: a body any partition or installation still holds is kept.
 *
 * Every write to the ledger waits for the calling action's `beforeEffect` right before it, so a call cancelled, revoked or stopped while it
 * worked records nothing; a scene callback writes only after its own `beforeEffect` returned, and a kept job on its captured authority.
 */
export function pluginEvidenceFor(context: PluginStartContext, partitionId: string, home: string | undefined,
  assertActive: () => void, store?: EvidenceContentStore): PluginEvidenceClient | undefined {
  if (home === undefined || !partitionId) return undefined;
  const holder = (holderKey: string): EvidenceHolder => {
    if (typeof holderKey !== "string" || holderKey.length < 1 || holderKey.length > 200) throw new ActionError("actions.input_invalid", "Evidence holder key must be 1 to 200 characters", { text_key: "common.error.invalid" });
    return { partition_id: partitionId, owner_install: context.install_id, holder_key: holderKey };
  };
  // Opened on each call, in this Home: the ledger and the store's folder and keys are the Home's, whichever Home the process is in.
  const withLedger = <T>(run: (ledger: EvidenceLedger) => T): T => {
    const ledger = openEvidenceLedger(home);
    try { return run(ledger); } finally { ledger.close(); }
  };
  const content = () => store ?? runWithMolisWorkHome(home, () => createEvidenceContentStore());
  /** The checks a call that may delete bodies passes, and the permissions the ledger sees on it. */
  const collecting = (): { readonly permissions: readonly string[] } => {
    assertActive();
    context.requireGrant(PLUGIN_EVIDENCE_COLLECT_PERMISSION);
    const scope = currentPluginInvocation();
    if (scope) assertCapturedPluginActionCurrent(scope, context);
    if (!scope || !("definition" in scope)) throw new ActionError("actions.forbidden", "Evidence collection requires the owning plugin action", { text_key: "common.error.forbidden" });
    if (!scope.definition.action.permissions.includes(PLUGIN_EVIDENCE_COLLECT_PERMISSION)) throw new ActionError("actions.forbidden", "Action did not declare evidence:collect", { text_key: "common.error.forbidden" });
    if (pluginInvocationReadOnly(scope)) throw new ActionError("actions.forbidden", "Read-only call cannot collect evidence", { text_key: "common.error.forbidden" });
    scope.signal?.throwIfAborted();
    return { permissions: [PLUGIN_EVIDENCE_COLLECT_PERMISSION] };
  };
  /** Right before a ledger write: the calling action's `beforeEffect`, so a call stopped while it worked writes nothing. */
  const beforeWrite = async (): Promise<void> => {
    const scope = currentPluginInvocation();
    if (!scope) return;
    if (pluginInvocationReadOnly(scope)) throw new ActionError("actions.forbidden", "Read-only call cannot hold or collect evidence", { text_key: "common.error.forbidden" });
    if ("definition" in scope) await scope.caller.beforeEffect();
    else if ("scene" in scope && !pluginSceneEffectPassed(scope)) throw new ActionError("actions.forbidden", "Scene write preceded beforeEffect", { text_key: "common.error.forbidden" });
    assertActive();
    context.requireGrant(PLUGIN_EVIDENCE_COLLECT_PERMISSION);
    assertCapturedPluginActionCurrent(scope, context);
  };
  const giveBack = async (holderKey: string, refs: readonly string[] | "all", candidates: readonly string[]): Promise<PluginEvidenceRelease> => {
    const who = holder(holderKey), caller = collecting();
    await beforeWrite();
    const outcome = runWithMolisWorkHome(home, () => withLedger(ledger => ledger.releaseAndCollect(caller, content(), who, refs, candidates)));
    return { holds_released: outcome.released, bodies_deleted: outcome.deleted.length, bodies_kept: outcome.kept.length };
  };
  // Answered as promises: the ledger is this process's SQLite today, but a holder may not assume it always will be.
  return Object.freeze<PluginEvidenceClient>({
    async hold(holderKey, contentRefs) {
      const who = holder(holderKey), refs = refsOf(contentRefs, "registration");
      assertActive();
      context.requireGrant(PLUGIN_EVIDENCE_COLLECT_PERMISSION);
      const scope = currentPluginInvocation();
      if (scope) {
        assertCapturedPluginActionCurrent(scope, context);
        scope.signal?.throwIfAborted();
      }
      await beforeWrite();
      return { held: withLedger(ledger => ledger.hold(who, refs)) };
    },
    reclaim: (holderKey, contentRefs) => giveBack(holderKey, refsOf(contentRefs, "reclamation"), contentRefs),
    release: (holderKey, candidates) => giveBack(holderKey, "all", refsOf(candidates, "release")),
  });
}
