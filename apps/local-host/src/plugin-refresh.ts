import { runRefreshAction } from "./refresh-action.js";
import { actionResultSubject, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginContribution, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTopic, PluginRefreshInput, PluginRefreshOutput, PluginRefreshPolicy } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { CallDescription, CallObservation } from "@molis-ai/molis-work-kernel";
import { commandFromPluginPage } from "./plugin-actions-client.js";
import type { PluginPageAuthority } from "./plugin-page-authority.js";
import { refreshAfterScheduledAction } from "./plugin-scheduler-owner.js";
import { invalidationTarget } from "./shell-events.js";

export function refreshCapability(manifest: PluginManifest, capability: string): boolean {
  return [manifest.home, manifest.overview_projection, manifest.mainline, manifest.badges,
    ...manifest.ui.views ?? [], ...manifest.search?.sources ?? []].some(slice => slice?.refresh?.action === capability);
}

export function settledPluginRefresh(pages: PluginPageAuthority, caller: ActionCallContext, action: CallDescription, observation: CallObservation): void {
  if (!action.plugin || !observation.outcome.ok || observation.aborted) return;
  const live = pages.refreshOwner(action.plugin.uuid, action.plugin.partition);
  const definition = live?.manifest.actions?.find(item => item.capability_id === action.capability_id && item.version === action.version);
  if (!live || !definition) return;
  const origin = commandFromPluginPage(caller)?.origin_page;
  if (refreshCapability(live.manifest, action.capability_id)) {
    const input = observation.input as PluginRefreshInput | undefined, output = observation.result as PluginRefreshOutput | undefined;
    if (output?.changed !== true || !Array.isArray(input?.topics)) return;
    const target = invalidationTarget({ topics: output.invalidated_topics ?? input.topics, subjects: input.subjects, revision: output.revision });
    refreshAfterScheduledAction(caller, action, () => pages.events.invalidate(live.owner, target, origin, true), "invalidate");
  } else if (action.operation === "command") {
    const subject = actionResultSubject(definition.action, observation.input, observation.result)?.subject;
    refreshAfterScheduledAction(caller, action, () => pages.events.invalidate(live.owner, {
      topics: definition.action.invalidates ?? ["self"], ...(subject ? { subjects: [subject] } : {}),
    }, origin), "invalidate");
  }
}

/** The existing delivery path already matched the subscriber, source, generation and grants. Never broadcast a publisher's subjects. */
export function refreshOnDelivery(contribution: PluginContribution,
  manifest: PluginManifest, context: PluginStartContext, partition: string | null, pages?: PluginPageAuthority) {
  if (!pages || contribution.kind !== "app") return contribution;
  const bindings: { topic: InvalidateTopic; policy: PluginRefreshPolicy }[] = [];
  for (const view of manifest.ui.views ?? []) if (view.refresh?.triggers?.length) bindings.push({ topic: `view:${view.view_id}`, policy: view.refresh });
  for (const topic of ["home", "mainline", "badges", "overview", "search"] as const) {
    const slices = topic === "overview" ? [manifest.overview_projection] : topic === "search" ? manifest.search?.sources ?? [] : [manifest[topic]];
    for (const slice of slices) if (slice?.refresh?.triggers?.length) bindings.push({ topic, policy: slice.refresh });
  }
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
        request => actions.invoke(definition, request.input, { signal: request.signal, beforeEffect: request.beforeEffect }));
      } catch { /* The subscriber already processed this event. A failed refresh cannot turn it into a redelivery. */ }
    }
  } } satisfies typeof contribution;
}
