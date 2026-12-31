import { ActionError, actionErrorFromAvailability, bindActionHandler, requireSynchronous, type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { type PluginRouteBinding, type PluginRouteRequest, type PluginRouteResponse, pluginErrors, type PluginManifest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { isRecord } from "./json-value.js";
import { UI_PAGE_ROUTE_PARAM_LIMIT, type UiPageRouteDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import { actionErrorResponse, isCodedFailure } from "./errors.js";

// L5-16: the Host holds and parses one complete UTF-8 JSON request per actor.
const BUFFER_BYTES = 32 * 1024 * 1024;

const BUFFER_IDLE_MS = 60_000;

interface Transfer {
  readonly id: string;
  readonly route: PluginRouteBinding;
  readonly project: string | undefined;
  readonly path: string;
  buffer: Buffer;
  bytes: number;
  offset: number;
  expires?: ReturnType<typeof setTimeout>;
  dispatching?: true;
}

const pending = new Map<string, Transfer>();

/** The Host reassembles large requests for this route before handing one complete request to the plugin. */
export function chunkedJsonRoute(route: PluginRouteBinding): PluginRouteBinding {
  return { ...route, chunked_json: true };
}

/** Run at the Host router so the actor's budget is shared across projects, routes, and plugin workers. */
export async function dispatchChunkedJsonRoute(route: PluginRouteBinding, request: PluginRouteRequest): Promise<PluginRouteResponse> {
  const body = request.body;
  if (request.method !== "POST" || !body || typeof body !== "object" || !("chunked_json" in body)) return route.handle(request);

  const invalid = () => new ActionError("actions.input_invalid", "Invalid chunked request", { text_key: "common.error.incomplete-request" });
  const chunk = body.chunked_json;
  if (!isRecord(chunk) || Object.keys(body).length !== 1) throw invalid();
  const { id, offset, text, final } = chunk as Record<string, unknown>;
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/u.test(id) || typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0
    || typeof text !== "string" || !text.length || /[\uD800-\uDFFF]/u.test(text) || typeof final !== "boolean") throw invalid();

  await request.execution?.beforeEffect?.();
  request.execution?.assert_authority_current?.();
  request.execution?.signal?.throwIfAborted();
  const actor = request.actor_id, project = request.execution?.project_id;
  // QEA-34: keep one active chunked upload per actor so another tab cannot reset or hijack it.
  const prior = pending.get(actor);
  if (prior && (prior.dispatching || prior.id !== id || prior.route !== route || prior.project !== project || prior.path !== request.pathname)) {
    throw new ActionError("actions.conflict", "Another chunked request is in progress", { text_key: "common.error.request-busy" });
  }
  if (offset !== (prior?.offset ?? 0)) throw invalid();

  const transfer: Transfer = prior ?? { id, route, project, path: request.pathname, buffer: Buffer.alloc(0), bytes: 0, offset: 0 };
  clearTimeout(transfer.expires);
  delete transfer.expires;
  const clear = () => { if (pending.get(actor) === transfer) pending.delete(actor); };
  try {
    const bytes = Buffer.byteLength(text), required = transfer.bytes + bytes;
    if (required > BUFFER_BYTES) {
      throw new ActionError("actions.input_too_large", "Chunked request exceeds the per-actor buffer limit", { details: { max_bytes: BUFFER_BYTES }, text_key: "common.error.request-too-large", text_args: { limit: BUFFER_BYTES } });
    }
    // Grow a byte buffer so many small chunks do not keep one string or array entry per chunk.
    if (required > transfer.buffer.length) {
      const next = Buffer.allocUnsafe(Math.min(BUFFER_BYTES, Math.max(required, 2 * transfer.buffer.length)));
      transfer.buffer.copy(next, 0, 0, transfer.bytes);
      transfer.buffer = next;
    }
    transfer.buffer.write(text, transfer.bytes, bytes, "utf8");
    transfer.bytes = required;
    transfer.offset += text.length;
    pending.set(actor, transfer);
    if (!final) {
      transfer.expires = setTimeout(clear, BUFFER_IDLE_MS);
      transfer.expires.unref();
      return { status: 200, body: { accepted: true } };
    }

    transfer.dispatching = true;
    let complete: unknown;
    try { complete = JSON.parse(transfer.buffer.toString("utf8", 0, transfer.bytes)); } catch { throw invalid(); }
    transfer.buffer = Buffer.alloc(0);
    return await route.handle({ ...request, body: complete });
  } finally {
    if (final || transfer.expires === undefined) clear();
  }
}

// The page routes a plugin declares (`ui.page_routes`, T-116 / PG-060): the grammar the Manifest is checked with and the one matcher the
// Host answers a GET path with, so the two cannot disagree and no plugin's route is written as code on the Host's side. A route has a
// path of lowercase literals and `:name` parameters and names the query parameters it reads; what a match gives is exactly those
// parameters, as strings no longer than `UI_PAGE_ROUTE_PARAM_LIMIT`, and nothing else of the request.

/** Bounds on what one Manifest declares as page routes. */
export const PAGE_ROUTE_LIMITS = Object.freeze({ routes: 32, segments: 8, query: 4, input: 8 });

const ROUTE_ID = /^[a-z][a-z0-9-]{0,63}$/u;

const PARAM_NAME = /^[a-z][a-z0-9_]{0,31}$/u;

const LITERAL = /^[a-z0-9_-]+$/u;

const TRUSTED_PARAMS: readonly string[] = ["actor_id", "project_id", "install_id", "idempotency_key", "control_token"];

type Segment = string | { readonly param: string };

/** The segments of a declared path, or what is wrong with it. */
function declaredSegments(path: unknown): readonly Segment[] | string {
  if (typeof path !== "string" || !path.startsWith("/")) return "The path must start with /";
  if (path === "/") return [];
  const parts = path.slice(1).split("/");
  if (parts.length > PAGE_ROUTE_LIMITS.segments) return `The path can have at most ${PAGE_ROUTE_LIMITS.segments} segments`;
  const segments: Segment[] = [];
  for (const part of parts) {
    if (part.startsWith(":")) {
      if (!PARAM_NAME.test(part.slice(1))) return `Parameter name ${part} can only use lowercase letters, digits and underscores, starting with a letter`;
      segments.push({ param: part.slice(1) });
    } else if (LITERAL.test(part)) segments.push(part);
    else return `Path segment “${part}” can only use lowercase letters, digits, underscores and hyphens, and cannot be empty`;
  }
  return segments;
}

/** Whether some path fits both patterns: the same length, and at every position the same literal or a parameter on either side. */
function overlap(left: readonly Segment[], right: readonly Segment[]): boolean {
  return left.length === right.length && left.every((segment, index) => typeof segment !== "string" || typeof right[index] !== "string" || segment === right[index]);
}

/** The names a route's request parameters have: its path parameters, then its query parameters. */
function parameterNames(segments: readonly Segment[], query: readonly string[]): string[] {
  return [...segments.flatMap(segment => typeof segment === "string" ? [] : [segment.param]), ...query];
}

/** Validate page routes, their forwarded inputs and parameters reserved for explicit frame reads. Never throws. */
export function pageRouteProblems(manifest: PluginManifest): string[] {
  const declared: unknown = manifest.ui.page_routes;
  const problems: string[] = [];
  const known = new Set<string>();
  if (declared !== undefined) {
    if (!Array.isArray(declared)) return ["ui.page_routes must be an array"];
    if (declared.length > PAGE_ROUTE_LIMITS.routes) problems.push(`ui.page_routes can have at most ${PAGE_ROUTE_LIMITS.routes} entries`);
    const seen = new Map<string, readonly Segment[]>();
    for (const route of declared as unknown[]) {
      const id = isRecord(route) && typeof route.route_id === "string" ? route.route_id : "";
      if (!isRecord(route) || !ROUTE_ID.test(id)) { problems.push("A page route is missing a valid route_id (lowercase letters, digits, hyphens, starting with a letter)"); continue; }
      if (seen.has(id)) { problems.push(`Page route is repeated: ${id}`); continue; }
      const segments = declaredSegments(route.path);
      if (typeof segments === "string") { problems.push(`Page route ${id}: ${segments}`); continue; }
      if (Object.keys(route).some(key => !["route_id", "path", "query", "params"].includes(key))) {
        problems.push(`Page route ${id} has unsupported fields`);
        continue;
      }
      const query: unknown = route.query ?? [];
      if (!Array.isArray(query) || query.length > PAGE_ROUTE_LIMITS.query || query.some(name => typeof name !== "string" || !PARAM_NAME.test(name))) {
        problems.push(`Page route ${id}: query must be at most ${PAGE_ROUTE_LIMITS.query} parameter names (lowercase letters, digits, underscores)`);
        continue;
      }
      const constants = route.params;
      if (constants !== undefined && (!isRecord(constants) || Object.keys(constants).length > PAGE_ROUTE_LIMITS.input
        || Object.entries(constants).some(([name, value]) => !PARAM_NAME.test(name) || typeof value !== "string" || !withinLimit(value)))) {
        problems.push(`Page route ${id}: params must be at most ${PAGE_ROUTE_LIMITS.input} valid parameter names with bounded string constants`);
        continue;
      }
      const names = [...parameterNames(segments, query as string[]), ...Object.keys(constants ?? {})];
      for (const name of names) if (TRUSTED_PARAMS.includes(name)) problems.push(`Page route ${id} cannot declare trusted field ${name}`);
      if (new Set(names).size !== names.length) problems.push(`Page route ${id} has a repeated parameter name`);
      for (const [other, otherSegments] of seen) if (overlap(segments, otherSegments)) problems.push(`Page routes ${id} and ${other} can match the same path`);
      seen.set(id, segments);
      for (const name of names) known.add(name);
    }
  }
  for (const view of Array.isArray(manifest.ui.views) ? manifest.ui.views : []) {
    for (const field of ["input", "read_input"] as const) {
      const names: unknown = view.stage_data?.[field];
      if (names === undefined) continue;
      const path = `View ${view.view_id} stage_data.${field}`;
      if (!Array.isArray(names) || !names.length || names.length > PAGE_ROUTE_LIMITS.input || names.some(name => typeof name !== "string" || !PARAM_NAME.test(name))) {
        problems.push(`${path} must be 1 to ${PAGE_ROUTE_LIMITS.input} parameter names`);
        continue;
      }
      if (new Set(names).size !== names.length) problems.push(`${path} has repeated parameter names`);
      for (const name of names) {
        if (TRUSTED_PARAMS.includes(name)) problems.push(`${path} cannot declare trusted field ${name}`);
        if (field === "input" && !known.has(name)) problems.push(`${path} points to ${name}, but this Manifest's page_routes has no such parameter`);
      }
    }
  }
  return problems;
}

/** What a declared route matched: its name and the parameters it declares that the request carried; a parameter that could not be read is `rejected`. */
export interface PageRouteMatch {
  readonly route_id: string;
  readonly params: Readonly<Record<string, string>>;
  /** The first declared parameter that was refused, and why: its path segment is not valid percent-encoding, or it is longer than the limit. */
  readonly rejected?: { readonly param: string; readonly reason: "encoding" | "too_long" };
}

const withinLimit = (value: string): boolean => value.length <= UI_PAGE_ROUTE_PARAM_LIMIT || (value.length <= 2 * UI_PAGE_ROUTE_PARAM_LIMIT && [...value].length <= UI_PAGE_ROUTE_PARAM_LIMIT);

/**
 * The route of `routes` that answers `pathname` (a path with the project's scope already taken off) and the parameters it declares.
 * The shape decides the route (segment count and literals; a parameter is one non-empty segment), the first declared one winning, and
 * only then are its parameters read: a path parameter is decoded once, a query parameter that is absent is not in `params`. Null when no
 * route has that shape. Nothing the route does not declare is read, and nothing is cut: a parameter over the limit is `rejected`.
 */
export function matchPageRoute(routes: readonly UiPageRouteDeclaration[], pathname: string, query: { get(name: string): string | null }): PageRouteMatch | null {
  const actual = pathname === "/" ? [] : pathname.startsWith("/") ? pathname.slice(1).split("/") : null;
  if (!actual) return null;
  for (const route of routes) {
    const segments = declaredSegments(route.path);
    if (typeof segments === "string" || segments.length !== actual.length) continue;
    if (!segments.every((segment, index) => typeof segment === "string" ? segment === actual[index] : actual[index] !== "")) continue;
    const params: Record<string, string> = { ...route.params };
    const outcome: { rejected?: NonNullable<PageRouteMatch["rejected"]> } = {};
    const take = (name: string, read: () => string | null): void => {
      if (Object.hasOwn(route.params ?? {}, name)) return;
      if (outcome.rejected) return;
      let value: string | null;
      try { value = read(); } catch { outcome.rejected = { param: name, reason: "encoding" }; return; }
      if (value === null) return;
      if (!withinLimit(value)) { outcome.rejected = { param: name, reason: "too_long" }; return; }
      params[name] = value;
    };
    segments.forEach((segment, index) => { if (typeof segment !== "string") take(segment.param, () => decodeURIComponent(actual[index]!)); });
    for (const name of route.query ?? []) take(name, () => query.get(name));
    return { route_id: route.route_id, params: Object.freeze(params), ...(outcome.rejected ? { rejected: outcome.rejected } : {}) };
  }
  return null;
}

/** The parameters a stage names in its `stage_data.input`: exactly those the request carried. Trusted identity and transport fields are refused even if declared. */
export function stageRequestParams(input: readonly string[] | undefined, params: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  const request: Record<string, string> = {};
  for (const name of input ?? []) {
    if (TRUSTED_PARAMS.includes(name)) throw pluginErrors.declaration_invalid(`stage_data.input cannot declare trusted field ${name}`, { key: "common.error.invalid" });
    if (Object.hasOwn(params, name)) request[name] = params[name]!;
  }
  return Object.freeze(request);
}

/** A match and the plugin whose Manifest declared the route. */
export interface DeclaredPageRouteMatch extends PageRouteMatch {
  readonly plugin_id: string;
}

/** The first plugin whose declared page routes answer `pathname`, with its match. One matcher for every plugin; no plugin is named. */
export function matchDeclaredPageRoute(manifests: Iterable<Pick<PluginManifest, "plugin_uuid" | "ui">>, pathname: string, query: { get(name: string): string | null }): DeclaredPageRouteMatch | null {
  for (const manifest of manifests) {
    const match = matchPageRoute(manifest.ui.page_routes ?? [], pathname, query);
    if (match) return { plugin_id: manifest.plugin_uuid, ...match };
  }
  return null;
}

// The two binders a plugin uses to put its actions behind an HTTP route or behind its owner (W3-02-C; they lived in the contracts, with
// a status table of their own). A route answers a failed action the way every other exit does: the status of the failure's kind and the one body.

/** The route's own request mapper rejecting the request is the caller's mistake, unless it already raised an error of ours. */
function routeInput<Input>(map: (request: PluginRouteRequest) => Input, request: PluginRouteRequest): Input {
  try { return map(request); }
  catch (error) {
    if (isCodedFailure(error)) throw error;
    throw new ActionError("actions.input_invalid", "Route input mapping failed", { text_key: "common.error.invalid" });
  }
}

/**
 * Check caller-supplied project fields against the bound project and pass only business fields to the action. The body is an object of
 * fields or nothing; a list is not fields (spread, it would become `{ "0": … }`), so it is the caller's mistake.
 */
export function projectRouteFields(request: PluginRouteRequest, projectId: PluginStartContext["project_id"]): Record<string, unknown> {
  if (Array.isArray(request.body)) throw new ActionError("actions.input_invalid", "Route body is a list, not an object of fields", { text_key: "common.error.invalid" });
  const fields = request.body && typeof request.body === "object" ? { ...request.body as Record<string, unknown> } : {};
  for (const requested of [request.query.project_id, fields.project_id]) {
    if (requested !== undefined && requested !== projectId) {
      throw new ActionError("actions.scope_mismatch", "Route request names another project", { text_key: "common.error.project-mismatch" });
    }
  }
  delete fields.project_id;
  return fields;
}

/** Validate `request.body` as a plain JSON object (returning a shallow copy); empty/absent bodies default to `{}` unless `allowEmpty` is `false`. */
export function routeJsonObject(
  request: PluginRouteRequest,
  invalid?: () => Error,
  options?: { readonly allowEmpty?: boolean },
): Record<string, unknown> {
  const raw = request.body;
  if (raw === undefined || raw === null) {
    if (options?.allowEmpty === false) {
      throw invalid?.() ?? new ActionError("actions.input_invalid", "Request body must be a JSON object", { text_key: "common.error.invalid" });
    }
    return {};
  }
  if (!isRecord(raw)) {
    throw invalid?.() ?? new ActionError("actions.input_invalid", "Request body must be a JSON object", { text_key: "common.error.invalid" });
  }
  return { ...raw };
}

/** Extract optional `cursor` and numeric `page_size` fields from a plugin route query string map. */
export function routePageQuery(query: Readonly<Record<string, string | undefined>> | undefined): PageRequest {
  if (!query) return {};
  return {
    ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
    ...(query.page_size !== undefined && query.page_size !== "" ? { page_size: Number(query.page_size) } : {}),
  };
}

export interface PluginRouteBinderOptions {
  /** When true, verify caller-supplied `project_id` against `context.project_id` via `projectRouteFields`. */
  readonly projectScoped?: boolean;
  /** When true (and `projectScoped` is not enabled), remove caller-supplied `project_id` from body fields. */
  readonly stripProjectId?: boolean;
  /** Custom refusal factory when `request.body` is not a plain JSON object. */
  readonly invalidBody?: () => Error;
  /** When false, reject undefined/null bodies in `body()` instead of defaulting to `{}`. Default: `true`. */
  readonly allowEmptyBody?: boolean;
}

export interface PluginRouteBinder {
  route(
    definition: ActionDefinition,
    routeId: string,
    input: (request: PluginRouteRequest, fields: Record<string, unknown>) => unknown,
  ): PluginRouteBinding;
  route(
    definition: ActionDefinition,
    input: (request: PluginRouteRequest, fields: Record<string, unknown>) => unknown,
  ): PluginRouteBinding;
  body(request: PluginRouteRequest): Record<string, unknown>;
  id(request: PluginRouteRequest): { readonly id: string | undefined };
  identified(request: PluginRouteRequest, fields?: Record<string, unknown>): Record<string, unknown>;
  page(request: PluginRouteRequest): PageRequest;
}

/** Create a curried plugin HTTP route binder sharing validated body, `id`, `identified`, and `page` request extractors. */
export function createPluginRouteBinder(
  context: PluginStartContext,
  options?: PluginRouteBinderOptions,
): PluginRouteBinder {
  const body = (request: PluginRouteRequest): Record<string, unknown> => {
    if (options?.projectScoped) return projectRouteFields(request, context.project_id);
    const fields = routeJsonObject(request, options?.invalidBody, { allowEmpty: options?.allowEmptyBody });
    if (options?.stripProjectId) delete fields.project_id;
    return fields;
  };
  const id = (request: PluginRouteRequest): { readonly id: string | undefined } => ({ id: request.params.id });
  const identified = (request: PluginRouteRequest, fields?: Record<string, unknown>): Record<string, unknown> => ({
    ...(fields ?? body(request)),
    id: request.params.id,
  });
  const page = (request: PluginRouteRequest): PageRequest => routePageQuery(request.query);
  function route(
    definition: ActionDefinition,
    routeIdOrInput: string | ((request: PluginRouteRequest, fields: Record<string, unknown>) => unknown),
    maybeInput?: (request: PluginRouteRequest, fields: Record<string, unknown>) => unknown,
  ): PluginRouteBinding {
    const routeId = typeof routeIdOrInput === "string" ? routeIdOrInput : definition.capability_id;
    const mapper = typeof routeIdOrInput === "string" ? maybeInput! : routeIdOrInput;
    return bindPluginActionRoute(
      context,
      definition,
      request => {
        const fields = options?.projectScoped || mapper.length >= 2 ? body(request) : {};
        return mapper(request, fields);
      },
      routeId,
    );
  }
  return { route, body, id, identified, page };
}

/** A plugin HTTP route only adapts transport to an action; execution always goes through the Host. */
export function bindPluginActionRoute<Input, Output>(
  context: PluginStartContext,
  definition: ActionDefinition<Input, Output>,
  input: (request: PluginRouteRequest) => Input,
  route_id = definition.capability_id,
): PluginRouteBinding {
  return { route_id, async handle(request) {
    try {
      if (!context.actor_id || request.actor_id !== context.actor_id) throw new ActionError("actions.forbidden", "Route actor does not match the plugin owner", { text_key: "common.error.forbidden" });
      if (!context.services?.actions) throw new ActionError("actions.unredeemed", "Host action service is unavailable", { text_key: "common.error.unavailable" });
      const emit = request.emit;
      return { status: 200, body: await context.services.actions.invoke(definition, routeInput(input, request), request.execution, emit ? { on_progress: event => emit(event) } : undefined) };
    } catch (error) {
      return actionErrorResponse(error);
    }
  } };
}

/** Whether the caller is the activation's owner and every dependency is available; asked in the plugin's process, or by the Host itself (`availability_asks`). */
export function ownerAvailability(context: Pick<PluginStartContext, "actor_id" | "services">, dependencies: readonly ActionReference[], caller: Pick<ActionCallContext, "actor_id">): ActionAvailability {
  if (!context.actor_id || caller.actor_id !== context.actor_id) return { available: false, code: "actions.owner_mismatch", reason: "Caller does not own the local data", text_key: "common.error.owner-only" };
  for (const dependency of dependencies) {
    const state = context.services?.actions?.availability(dependency);
    if (!state) return { available: false, code: "actions.dependency_unknown", reason: "Host dependency check is unavailable", text_key: "common.error.unavailable" };
    if (!state.available) return state;
  }
  return { available: true };
}

/** An action over the local owner's personal state and 成果: it runs only for that owner and never impersonates the startup owner. */
export function bindOwnerPluginAction<Input, Output>(
  context: PluginStartContext,
  definition: ActionDefinition<Input, Output>,
  /** `caller` says which project the call is for, for a Home instance whose actions serve the caller's project. */
  handle: (input: Input, beforeWrite: () => Promise<void>, caller: ActionExecutionContext) => Output | Promise<Output>,
  dependencies: readonly ActionReference[] = [],
): ActionHandlerBinding {
  const checkDependencies = (caller: ActionCallContext): ActionAvailability => ownerAvailability(context, dependencies, caller);
  return bindActionHandler(definition, async (input, caller) => {
    const owner = checkDependencies(caller);
    if (!owner.available) throw actionErrorFromAvailability(owner);
    const beforeWrite = async () => {
      caller.signal?.throwIfAborted();
      if (!context.services?.actions) throw new ActionError("actions.unredeemed", "Host action service is unavailable", { text_key: "common.error.unavailable" });
      // The plugin's own registration of this action: look up the single action instead of discovering the full project catalog on every write.
      const reference = { capability_id: definition.capability_id, provider_id: context.provider_id };
      const candidate = await context.services.actions.discoverOne(reference);
      const current = candidate && candidate.provider.plugin_install_id === context.install_id ? candidate : undefined;
      if (!current) throw new ActionError("actions.missing", "Action registration was removed before save", { text_key: "common.error.save-unavailable" });
      await caller.validate_authority?.({ capability_id: definition.capability_id, provider_id: current.provider.provider_id });
      if (!current.availability.available) throw actionErrorFromAvailability(current.availability);
      await caller.beforeEffect();
      for (const permission of definition.action.permissions) context.requireGrant(permission);
      requireSynchronous(caller.assert_authority_current?.(), "Final authorization check must be synchronous");
      caller.signal?.throwIfAborted();
    };
    // A query writes nothing, and the registry already routed it to the live registration after the Host checked its
    // availability. Only a command confirms, before it writes, that the action is still the one published: discovering
    // every action of the project on each read made plain page refreshes pay for it.
    if (definition.operation !== "query") await beforeWrite();
    return handle(input, beforeWrite, caller);
  }, dependencies.length || !definition.action.owner_only ? { availability: checkDependencies, availability_asks: dependencies.map(({ capability_id, provider_id }) => ({ capability_id, provider_id })) } : undefined);
}
