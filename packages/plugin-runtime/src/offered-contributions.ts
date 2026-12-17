import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginContribution, PluginManifest, PluginRouteBinding, PluginRouteRequest, PluginRouteResponse, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isCodedFailure } from "@molis-ai/molis-work-plugin-sdk";

import { currentPluginInvocation, endPluginRoute, pluginActivationOpen, runInPluginRoute, type PluginRouteCall } from "./action-scope.js";
import type { PluginContributionSource } from "./lifecycle.js";
import { codedRouteAnswer, refusalAnswer, streamsLines } from "./routes.js";

/**
 * What each running activation offers, keyed by installation. A route an activation offers runs as a call of its own (BL-403,
 * `runInPluginRoute`): while it is open, what a service refuses it reaches the handler as an error instead of nothing. When the
 * activation is withdrawn (it stops, crashes or is replaced), a request still waiting is answered at once with 403 and its route
 * ends, so what its code calls after the activation stopped does nothing (BL-411); a request that comes later, through a binding
 * someone kept, meets the same 403 and never reaches the handler. A streamed route is not answered early: the router's own watch
 * of the instance cancels the call (`PluginActiveInstance.watch`). A route's failure that carries a code of ours is answered by its kind, the
 * way every exit answers one (BL-404), so the plugin writes no catch of its own; any other failure goes on to the Host, which
 * answers it with its generic sentence and keeps the raw message out of the answer.
 */
export class OfferedContributions {
  readonly #offered = new Map<string, Offer & { source?: PluginContributionSource }>();
  constructor(private readonly context: (installId: string) => PluginStartContext | undefined) {}

  get(installId: string, readSource?: (source: PluginContributionSource) => void): PluginContribution | undefined {
    const offered = this.#offered.get(installId);
    if (readSource && offered?.source && pluginActivationOpen(offered.source.activation)) readSource(offered.source);
    return offered?.contribution;
  }

  has(installId: string): boolean {
    return this.#offered.has(installId);
  }

  /** `manifest` is the one the activation was redeemed against: it says which routes stream. */
  set(installId: string, contribution: PluginContribution, manifest: PluginManifest): void {
    this.delete(installId);
    const activation = this.context(installId);
    this.#offered.set(installId, { ...offer(contribution, manifest, activation), source: activation && { manifest, activation } });
  }

  delete(installId: string): void {
    this.#offered.get(installId)?.withdraw();
    this.#offered.delete(installId);
  }
}

interface Offer {
  readonly contribution: PluginContribution;
  withdraw(): void;
}

const stoppedAnswer = () => refusalAnswer(new ActionError("actions.forbidden", "The plugin instance stopped", { text_key: "common.error.plugin-unavailable" }));

function offer(contribution: PluginContribution, manifest: PluginManifest, context: PluginStartContext | undefined): Offer {
  if (!contribution.routes?.length) return { contribution, withdraw: () => undefined };
  // The router's own test for a streamed route (`routes.ts`): a route it streams is never raced against the 403 and cut short, and one
  // it answers plainly is answered 403 at once.
  const streamed = new Set((manifest.routes ?? []).filter(streamsLines).map(route => route.route_id));
  const waiting = new Set<() => void>();
  let withdrawn = false;
  const answer = (binding: PluginRouteBinding, request: PluginRouteRequest): Promise<PluginRouteResponse> => {
    if (withdrawn) return Promise.resolve(stoppedAnswer());
    const route: PluginRouteCall = { route_id: binding.route_id, instance: context, caller: request.execution, parent: currentPluginInvocation() };
    let answerStopped: (response: PluginRouteResponse) => void = () => undefined;
    const ended = new Promise<PluginRouteResponse>(resolve => { answerStopped = resolve; });
    const end = () => { endPluginRoute(route); answerStopped(stoppedAnswer()); };
    waiting.add(end);
    // After a withdrawal the 403 has answered: an uncoded error the handler's tail throws then reaches only the race, and is dropped on
    // purpose. The request was answered and the tail's service calls do nothing (BL-411); no Host log records it yet.
    const handled = new Promise<PluginRouteResponse>(resolve => resolve(runInPluginRoute(route, () => {
      const permission = manifest.routes?.find(item => item.route_id === binding.route_id)?.permission;
      if (permission) context?.requireGrant(permission);
      return binding.handle(request);
    }))).catch(codedAnswer);
    return (streamed.has(binding.route_id) ? handled : Promise.race([handled, ended])).finally(() => waiting.delete(end));
  };
  return {
    contribution: { ...contribution, routes: contribution.routes.map(binding => ({ ...binding, handle: (request: PluginRouteRequest) => answer(binding, request) })) },
    withdraw() {
      withdrawn = true;
      for (const end of waiting) end();
      waiting.clear();
    },
  };
}

function codedAnswer(error: unknown): PluginRouteResponse {
  if (isCodedFailure(error)) return codedRouteAnswer(error);
  throw error;
}
