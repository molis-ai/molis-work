import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  PluginManifest,
  PluginRouteDeclaration,
  PluginRouteMethod,
  PluginRouteRequest,
  PluginRouteResponse,
  PluginExecutionControl,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { actionErrorResponse, answeredFailure, createExecutionLifetime, dispatchChunkedJsonRoute, isCodedFailure } from "@molis-ai/molis-work-plugin-sdk";

import type { PluginHostLifecycle } from "./lifecycle.js";
import { isOwnedRefusal } from "./plugin-refusal-door.js";

/** Every Plugin route lives under this prefix. A Plugin never owns a bare path. */
export const PLUGIN_ROUTE_PREFIX = "/api/plugins";

export interface PluginRouteMatch {
  plugin_id: string;
  route_id: string;
  method: PluginRouteMethod;
  params: Record<string, string>;
  permission: string | null;
  /** The body limit the route declares; null leaves it to the Host. */
  max_body_bytes: number | null;
  /** The route answers with a stream of lines (`PluginRouteStreamLine`). */
  stream: boolean;
}

interface CompiledRoute {
  plugin_id: string;
  route_id: string;
  method: PluginRouteMethod;
  segments: string[];
  permission: string | null;
  max_body_bytes: number | null;
  stream: boolean;
}

/**
 * Whether a declared route answers with a stream of lines: the one stream the Manifest admits, `"ndjson"` on a POST route. The router
 * and the withdrawal of an activation's routes (`offered-contributions.ts`) both ask this, so a route they disagree on cannot exist.
 */
export function streamsLines(route: Pick<PluginRouteDeclaration, "method" | "stream">): boolean {
  return route.method === "POST" && route.stream === "ndjson";
}

const refusalAnswers = new WeakMap<PluginRouteResponse, unknown>();

/**
 * A route answer that stands for a refusal that is not the plugin's own words: the router's own, or one the Host knows the owner of that
 * the handler let through unchanged (`isOwnedRefusal`). The Host's exit reads it as its owner raised it (`routeRefusal`); any other answer
 * is the plugin's, read only in the words it may name.
 */
export function refusalAnswer(error: unknown): PluginRouteResponse {
  const answer = actionErrorResponse(error);
  refusalAnswers.set(answer, error);
  return answer;
}

/** The answer a coded failure gives: as its owner raised it when the Host knows that owner (`refusalAnswer`), else as the plugin's own. */
export function codedRouteAnswer(error: unknown): PluginRouteResponse {
  return isOwnedRefusal(error) ? refusalAnswer(error) : actionErrorResponse(error);
}

/** The refusal a route answer stands for, when it is not the plugin's own (`refusalAnswer`). */
export function routeRefusal(answer: PluginRouteResponse): unknown {
  return refusalAnswers.get(answer);
}

function compile(manifest: PluginManifest): CompiledRoute[] {
  return (manifest.routes ?? []).map((route) => ({
    plugin_id: manifest.plugin_uuid,
    route_id: route.route_id,
    method: route.method,
    segments: route.path.split("/").filter((segment) => segment !== ""),
    permission: route.permission ?? null,
    max_body_bytes: route.max_body_bytes ?? null,
    stream: streamsLines(route),
  }));
}

/**
 * The decoded segments after the prefix. A segment with bad percent-encoding is kept as written and the path marked `malformed`, so the
 * matcher can still tell whether it is one of the declared shapes (`matchRoute`).
 */
function splitPath(pathname: string): { parts: string[]; malformed: boolean } | null {
  if (!pathname.startsWith(`${PLUGIN_ROUTE_PREFIX}/`)) return null;
  let malformed = false;
  const parts = pathname.slice(PLUGIN_ROUTE_PREFIX.length + 1)
    .split("/")
    .filter((segment) => segment !== "")
    .map((segment) => {
      try { return decodeURIComponent(segment); } catch (error) {
        if (!(error instanceof URIError)) throw error;
        malformed = true;
        return segment;
      }
    });
  return { parts, malformed };
}

/** Matching for a page capability and actual dispatch uses the same compiled Manifest routes. */
export function pluginRouteMatcher(manifest: PluginManifest): (method: string, pathname: string) => PluginRouteMatch | null {
  const routes = compile(manifest);
  return (method, pathname) => matchRoute(routes, method, pathname);
}

function matchRoute(routes: readonly CompiledRoute[], method: string, pathname: string): PluginRouteMatch | null {
  const split = splitPath(pathname);
  if (split === null || split.parts.length === 0) return null;
  const [pluginId, ...rest] = split.parts;
  for (const route of routes) {
    if (route.plugin_id !== pluginId || route.method !== method) continue;
    if (route.segments.length !== rest.length) continue;
    const params: Record<string, string> = {};
    let matched = true;
    for (let index = 0; index < route.segments.length; index += 1) {
      const segment = route.segments[index]!;
      const value = rest[index]!;
      if (segment.startsWith(":")) {
        params[segment.slice(1)] = value;
        continue;
      }
      if (segment !== value) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;
    // One of the declared shapes with bad percent-encoding is the caller's invalid path (400), before any handler runs; any other
    // shape is no route of this plugin (null).
    if (split.malformed) throw new ActionError("actions.input_invalid", "Malformed percent encoding in plugin route", { text_key: "common.error.invalid" });
    return {
      plugin_id: route.plugin_id,
      route_id: route.route_id,
      method: route.method,
      params,
      permission: route.permission,
      max_body_bytes: route.max_body_bytes,
      stream: route.stream,
    };
  }
  return null;
}

/** Progress from an instance that is no longer active is refused there and then, not left to the watch that ends the stream. */
function liveEmit(instance: { active(): boolean }, emit: NonNullable<PluginRouteRequest["emit"]>): NonNullable<PluginRouteRequest["emit"]> {
  return (event) => {
    if (!instance.active()) throw new ActionError("actions.cancelled", "Plugin stopped while streaming", { text_key: "common.error.cancelled" });
    emit(event);
  };
}

export interface PluginRouteDispatchInput {
  method: string;
  pathname: string;
  query?: Readonly<Record<string, string>>;
  body?: unknown;
  actor_id: string;
  /**
   * Whether the installation behind the route holds a permission, which the Host asks the permission service as it dispatches
   * (`PluginRuntimeApi.holds`); never the caller's own permissions. A declared route permission must be held; none given, none is.
   */
  holds?: (permission: string) => boolean;
  /** Internal callers may preserve their invocation guard. HTTP adapters must not read this from request data. */
  execution?: PluginExecutionControl;
  /** Where a streamed route's progress goes; handed to the handler only when the route declares `stream`. */
  emit?: PluginRouteRequest["emit"];
  /** Told once if the instance stops while a streamed route runs, so the caller can end the call and the stream at once. */
  stopped?: () => void;
}

/**
 * Mounts declared Plugin routes under one Host-owned prefix.
 *
 * The Host owns matching, the prefix and the permission check; the Plugin owns
 * only the handler. An undeclared path never reaches a Plugin, and a declared
 * route with no handler is a Plugin fault rather than a silent 404.
 */
export class PluginRouteRouter {
  readonly #routes: CompiledRoute[];
  readonly #lifecycle: PluginHostLifecycle;

  constructor(lifecycle: PluginHostLifecycle, manifests: readonly PluginManifest[]) {
    this.#lifecycle = lifecycle;
    this.#routes = manifests.flatMap(compile);
  }

  match(method: string, pathname: string): PluginRouteMatch | null {
    return matchRoute(this.#routes, method, pathname);
  }

  /** Returns null when no Plugin declares this path, so the Host can fall through. */
  async dispatch(input: PluginRouteDispatchInput): Promise<PluginRouteResponse | null> {
    let match: PluginRouteMatch | null;
    try { match = this.match(input.method, input.pathname); } catch (error) {
      if (isCodedFailure(error)) return refusalAnswer(error);
      throw error;
    }
    if (!match) return null;
    const assertCallerReady = (): PluginRouteResponse | null => {
      try {
        const signal = input.execution?.signal;
        if (signal?.aborted) {
          throw isCodedFailure(signal.reason) ? signal.reason : new ActionError("actions.cancelled", "Plugin route request cancelled", { text_key: "common.error.cancelled" });
        }
        input.execution?.assert_authority_current?.();
      } catch (error) {
        if (isCodedFailure(error)) return refusalAnswer(error);
        throw error;
      }
      // The router's own refusals are the platform's: the same facts the action layer already names, with the same sentences.
      if (match.permission !== null && !(input.holds?.(match.permission) ?? false)) {
        return refusalAnswer(new ActionError("actions.forbidden", "Caller no longer holds the plugin route permission", { text_key: "workbench.plugin-runtime.error.permission-required" }));
      }
      if (this.#lifecycle.generation(match.plugin_id) === undefined) {
        return refusalAnswer(new ActionError("actions.plugin_disabled", "Plugin is disabled in this project", { text_key: "common.error.plugin-disabled" }));
      }
      return null;
    };
    const refusedBeforeStart = assertCallerReady();
    if (refusedBeforeStart) return refusedBeforeStart;
    const generationBefore = this.#lifecycle.generation(match.plugin_id);

    const instance = await this.#lifecycle.ensureStarted(match.plugin_id);
    // C-09: re-verify cancellation, caller authority, UPS route permission, enablement, and generation after async start.
    const refusedAfterStart = assertCallerReady();
    if (refusedAfterStart) return refusedAfterStart;
    if (this.#lifecycle.generation(match.plugin_id) !== generationBefore) {
      return refusalAnswer(new ActionError("actions.plugin_unavailable", "Plugin generation changed during startup", { text_key: "workbench.plugin-runtime.error.installation-changed" }));
    }
    if (!instance || !instance.active()) {
      return refusalAnswer(new ActionError("actions.plugin_unavailable", "Plugin is stopped or disabled", { text_key: "common.error.plugin-unavailable" }));
    }
    const binding = (instance.contribution.routes ?? [])
      .find((candidate) => candidate.route_id === match.route_id);
    if (!binding) {
      // Redemption refuses this shape at start; should it happen anyway the caller did nothing wrong, and the call fails closed.
      return refusalAnswer(new ActionError("actions.execution_failed", "No handler for the declared plugin route", { text_key: "common.error.internal" }));
    }

    const lifetime = match.stream ? createExecutionLifetime({ signal: input.execution?.signal }) : undefined;
    const request: PluginRouteRequest = {
      method: match.method,
      pathname: input.pathname,
      params: match.params,
      query: input.query ?? {},
      body: input.body ?? null,
      actor_id: input.actor_id,
      ...(input.execution ? { execution: input.execution } : {}),
      ...(match.stream && input.emit ? { emit: liveEmit(instance, event => { lifetime?.assertActive(); input.emit!(event); }) } : {}),
    };
    const unwatch = match.stream && input.stopped ? instance.watch(input.stopped) : undefined;
    try {
      lifetime?.assertActive();
      const result = binding.chunked_json ? dispatchChunkedJsonRoute(binding, request) : binding.handle(request);
      const answer = await (lifetime ? lifetime.wait(Promise.resolve(result)) : result);
      // An answer the handler made from a refusal whose owner the Host knows (`bindPluginActionRoute` answers its action's failure, the
      // Host's own included) reads as that owner's, as when the handler throws it.
      const failure = answeredFailure(answer);
      if (isOwnedRefusal(failure) && !refusalAnswers.has(answer)) refusalAnswers.set(answer, failure);
      return answer;
    } catch (error) {
      if (isCodedFailure(error)) return codedRouteAnswer(error);
      throw error;
    } finally {
      unwatch?.();
      lifetime?.dispose();
    }
  }
}
