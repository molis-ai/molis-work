import { runRefreshAction } from "./refresh-action.js";
import { actionResultSubject, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { contributionPolicies, type PluginContribution, type PluginManifest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTopic, PluginRefreshInput, PluginRefreshOutput, PluginRefreshPolicy } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { CallDescription, CallObservation } from "@molis-ai/molis-work-kernel";
import { ARTIFACTS_PLUGIN_ID, ARTIFACTS_PROVIDER_ID } from "@molis-ai/molis-work-module-artifacts";
import { commandFromPluginPage } from "./plugin-actions-client.js";
import type { PluginPageAuthority } from "./plugin-page-authority.js";

export function refreshCapability(manifest: PluginManifest, capability: string): boolean {
  return contributionPolicies(manifest).some(policy => policy.refresh?.action === capability);
}

export function settledPluginRefresh(pages: PluginPageAuthority, caller: ActionCallContext, action: CallDescription, observation: CallObservation): void {
  if (!action.plugin || !observation.outcome.ok || observation.aborted) return;
  const live = pages.refreshOwner(action.plugin.uuid, action.plugin.partition);
  const definition = live?.manifest.actions?.find(item => item.capability_id === action.capability_id);
  if (!live || !definition) return;
  const origin = commandFromPluginPage(caller, action.plugin.uuid)?.origin_page;
  if (refreshCapability(live.manifest, action.capability_id)) {
    const input = observation.input as PluginRefreshInput | undefined, output = observation.result as PluginRefreshOutput | undefined;
    if (output?.changed !== true || !Array.isArray(input?.topics)) return;
    const target = { topics: output.invalidated_topics ?? input.topics, subjects: input.subjects, revision: output.revision };
    pages.events.invalidate(live.owner, target, origin, true);
  } else if (action.operation === "command") {
    const subject = definition.action.result_subject
      ? actionResultSubject(definition.action, observation.input, observation.result)?.subject : undefined;
    pages.events.invalidate(live.owner, {
      topics: definition.action.invalidates ?? ["self"], ...(subject ? { subjects: [subject] } : {}),
    }, origin);
  }
}

/**
 * Versions a plugin keeps itself came to a partition, or left it, outside a pin there (another device's, or with an object that moved): what
 * search holds of its 成果库 is read again. The library itself reads them on its next list.
 */
export function keptVersionsChanged(pages: PluginPageAuthority, partitionId: string): void {
  pages.events.invalidate({ plugin_uuid: ARTIFACTS_PLUGIN_ID, provider_id: ARTIFACTS_PROVIDER_ID, partition_id: partitionId, current: () => true }, { topics: ["search"] });
}

/** The existing delivery path already matched the subscriber, source, generation and grants. Never broadcast a publisher's subjects. */
export function refreshOnDelivery(contribution: PluginContribution,
  manifest: PluginManifest, context: PluginStartContext, partition: string | null, pages?: PluginPageAuthority) {
  if (!pages || contribution.kind !== "app") return contribution;
  const bindings: { topic: InvalidateTopic; policy: PluginRefreshPolicy }[] = contributionPolicies(manifest)
    .flatMap(({ topic, refresh }) => refresh?.triggers?.length ? [{ topic, policy: refresh }] : []);
  if (!bindings.length) return contribution;
  const original = contribution.onEvent;
  return { ...contribution, async onEvent(event, delivery) {
    await original?.call(contribution, event, delivery);
    delivery.beforeEffect();
    const live = pages.refreshOwner(manifest.plugin_uuid, partition);
    if (!live) return;
    const byAction = new Map<string | undefined, Set<InvalidateTopic>>();
    for (const { topic, policy } of bindings) if (policy.triggers?.includes(event.event_type_id)) {
      const topics = byAction.get(policy.action) ?? new Set(); topics.add(topic); byAction.set(policy.action, topics);
    }
    for (const [capability, topics] of byAction) {
      delivery.beforeEffect();
      if (capability === undefined) { pages.events.invalidate(live.owner, { topics: [...topics] }); continue; }
      const definition = manifest.actions?.find(item => item.capability_id === capability), actions = context.services?.actions;
      if (!definition || !actions) continue;
      const input = { trigger: "event" as const, topics: [...topics] };
      // The subscriber invokes its own registered action, using its delivery authority, just as in its handler.
      try {
        await runRefreshAction(live.owner.lifetime.signal, { input, reference: definition, project_id: partition, signal: delivery.signal,
          assertCurrent: delivery.beforeEffect, beforeEffect: async () => delivery.beforeEffect(), beforeBackgroundEffect: async () => delivery.beforeEffect() },
        request => actions.invoke(definition, request.input, { signal: request.signal, beforeEffect: request.beforeEffect, assert_authority_current: request.assertCurrent }));
      } catch { /* The subscriber already processed this event. A failed refresh cannot turn it into a redelivery. */ }
    }
  } } satisfies typeof contribution;
}
