import assert from "node:assert/strict";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * The stop hook of a `homeProbe` (or a probe built on one) when it runs in a partition (batch 109-3). It checks what the probe's own hook
 * checks, that the stopped activation lost its storage authority, with the refusal the partition executor gives (`plugin.grant_denied`),
 * not the Home executor's `actions.forbidden`; then records the refusal in `stopped` and runs `after` (the probe's `behavior.stop`).
 */
export function partitionStop<T extends { definition: PluginDefinition; stopped: unknown[] }>(probe: T,
  after: (context: PluginStartContext) => Promise<void> | void = () => {}): T {
  probe.definition.stop = async context => {
    let refusal: unknown;
    try { context.services!.storage!.set("after-stop", "refused"); } catch (error) { refusal = error; }
    assert.ok(refusal instanceof Error && "code" in refusal, "the real stop hook must lose its storage authority");
    assert.equal(refusal.code, "plugin.grant_denied");
    probe.stopped.push(refusal);
    await after(context);
  };
  return probe;
}
