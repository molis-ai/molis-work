import { functionsActions, functionAuthoringActions, functionContextActions, functionNamesakeActions } from "@molis-ai/molis-work-module-judgment-rules";
import type { ActionDefinition, BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";

type FunctionsHttpMethod = "GET" | "POST";

interface FunctionsHttpRouteRequest {
  readonly method: FunctionsHttpMethod;
  readonly pathname: string;
  readonly query: URLSearchParams;
  readonly body: Readonly<Record<string, unknown>>;
}

interface FunctionsHttpRouteResponse {
  readonly status: number;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface FunctionsHttpRouteContext {
  readonly params: Readonly<Record<string, string>>;
  readonly request: FunctionsHttpRouteRequest;
}

export type FunctionsHttpRouteHandler = (
  context: FunctionsHttpRouteContext,
) => FunctionsHttpRouteResponse | Promise<FunctionsHttpRouteResponse>;

interface FunctionsHttpRouteDefinition {
  readonly route_id: string;
  readonly method: FunctionsHttpRouteRequest["method"];
  readonly pattern: RegExp;
  readonly param_names?: readonly string[];
}

interface FunctionsHttpRouteBinding extends FunctionsHttpRouteDefinition {
  readonly handle: FunctionsHttpRouteHandler;
}

const route = (
  route_id: string,
  method: FunctionsHttpRouteRequest["method"],
  pattern: RegExp,
  param_names: readonly string[] = [],
): FunctionsHttpRouteDefinition => ({ route_id, method, pattern, param_names });

const FUNCTIONS_HTTP_ROUTES = [
  route("functions.list", "GET", /^\/api\/functions$/u),
  route("functions.create", "POST", /^\/api\/functions$/u),
  route("functions.catalog", "GET", /^\/api\/functions\/catalog$/u),
  route("functions.namesakes", "GET", /^\/api\/functions\/namesakes$/u),
  route("functions.namesakes.choose", "POST", /^\/api\/functions\/namesakes$/u),
  route("functions.published", "GET", /^\/api\/functions\/published$/u),
  route("functions.get", "GET", /^\/api\/functions\/([^/]+)$/u, ["id"]),
  route("functions.update", "POST", /^\/api\/functions\/([^/]+)$/u, ["id"]),
  route("functions.preview", "POST", /^\/api\/functions\/([^/]+)\/preview$/u, ["id"]),
  route("functions.delete", "POST", /^\/api\/functions\/([^/]+)\/delete$/u, ["id"]),
  route("functions.sample.add", "POST", /^\/api\/functions\/([^/]+)\/samples$/u, ["id"]),
  route("functions.sample.delete", "POST", /^\/api\/functions\/([^/]+)\/samples\/delete$/u, ["id"]),
  route("functions.places", "GET", /^\/api\/functions\/([^/]+)\/places$/u, ["id"]),
  route("functions.configure", "POST", /^\/api\/functions\/([^/]+)\/configure$/u, ["id"]),
] as const satisfies readonly FunctionsHttpRouteDefinition[];

function decodeRouteParams(binding: FunctionsHttpRouteDefinition, matched: RegExpExecArray): Record<string, string> {
  return Object.fromEntries((binding.param_names ?? []).map((name, index) => {
    const raw = matched[index + 1] ?? "";
    try {
      return [name, decodeURIComponent(raw)];
    } catch {
      return [name, ""];
    }
  }));
}

export class FunctionsHttpRouteTable {
  private readonly bindings: readonly FunctionsHttpRouteBinding[];

  constructor(handlers: Readonly<Record<string, FunctionsHttpRouteHandler>>) {
    this.bindings = FUNCTIONS_HTTP_ROUTES.map((definition) => {
      const handle = handlers[definition.route_id];
      if (!handle) throw new Error(`Missing Host binding for functions route ${definition.route_id}`);
      return { ...definition, handle };
    });
  }

  async handle(request: FunctionsHttpRouteRequest): Promise<FunctionsHttpRouteResponse | null> {
    for (const binding of this.bindings) {
      if (binding.method !== request.method) continue;
      const matched = binding.pattern.exec(request.pathname);
      if (!matched) continue;
      return binding.handle({ params: decodeRouteParams(binding, matched), request });
    }
    return null;
  }
}

interface FunctionsActionBinding {
  readonly definition: ActionDefinition;
  readonly args: (context: FunctionsHttpRouteContext) => unknown;
}

const revisionArgs = ({ params, request }: FunctionsHttpRouteContext) => ({ ...request.body, id: params.id });

const FUNCTIONS_ACTION_BINDINGS: Readonly<Record<(typeof FUNCTIONS_HTTP_ROUTES)[number]["route_id"], FunctionsActionBinding>> = {
  "functions.list": { definition: functionAuthoringActions.list, args: () => ({}) },
  "functions.create": { definition: functionAuthoringActions.create, args: ({ request }) => request.body },
  "functions.catalog": { definition: functionContextActions.catalog, args: () => ({}) },
  "functions.namesakes": { definition: functionNamesakeActions.list, args: () => ({}) },
  "functions.namesakes.choose": { definition: functionNamesakeActions.choose, args: ({ request }) => request.body },
  "functions.published": { definition: functionsActions.list, args: () => ({}) },
  "functions.get": { definition: functionAuthoringActions.get, args: ({ params }) => ({ id: params.id }) },
  "functions.update": { definition: functionAuthoringActions.update, args: ({ params, request }) => ({ id: params.id, patch: request.body }) },
  "functions.preview": { definition: functionAuthoringActions.preview, args: revisionArgs },
  "functions.delete": { definition: functionAuthoringActions.delete, args: revisionArgs },
  "functions.sample.add": { definition: functionAuthoringActions.addSample, args: revisionArgs },
  "functions.sample.delete": { definition: functionAuthoringActions.removeSample, args: revisionArgs },
  "functions.places": { definition: functionContextActions.places, args: ({ params }) => ({ id: params.id }) },
  "functions.configure": { definition: functionContextActions.configure, args: revisionArgs },
};

const FUNCTIONS_DISPATCH_TABLE = FUNCTIONS_HTTP_ROUTES.map(routeDef => ({
  ...routeDef,
  action: FUNCTIONS_ACTION_BINDINGS[routeDef.route_id],
}));

/** Module-level route dispatch without allocating a per-request route table or handler map. */
export async function dispatchFunctionsHttpRoute(
  actions: BoundActionClient,
  request: FunctionsHttpRouteRequest,
): Promise<FunctionsHttpRouteResponse | null> {
  for (const entry of FUNCTIONS_DISPATCH_TABLE) {
    if (entry.method !== request.method) continue;
    const matched = entry.pattern.exec(request.pathname);
    if (!matched) continue;
    const context: FunctionsHttpRouteContext = { params: decodeRouteParams(entry, matched), request };
    return { status: 200, body: await actions.invoke(entry.action.definition, entry.action.args(context)) };
  }
  return null;
}

/** HTTP names remain stable; all rule business calls enter the registered service. */
export function createFunctionsRouteHandlers(
  options: { actions: BoundActionClient },
): Record<string, FunctionsHttpRouteHandler> {
  return Object.fromEntries(Object.entries(FUNCTIONS_ACTION_BINDINGS).map(([routeId, binding]) => [
    routeId,
    async (context: FunctionsHttpRouteContext) => ({ status: 200, body: await options.actions.invoke(binding.definition, binding.args(context)) }),
  ]));
}
