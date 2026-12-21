import { functionsActions, functionAuthoringActions, functionContextActions } from "@molis-ai/molis-work-module-judgment-rules";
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
  route("functions.published", "GET", /^\/api\/functions\/published$/u),
  route("functions.get", "GET", /^\/api\/functions\/([^/]+)$/u, ["id"]),
  route("functions.update", "POST", /^\/api\/functions\/([^/]+)$/u, ["id"]),
  route("functions.preview", "POST", /^\/api\/functions\/([^/]+)\/preview$/u, ["id"]),
  route("functions.delete", "POST", /^\/api\/functions\/([^/]+)\/delete$/u, ["id"]),
  route("functions.sample.add", "POST", /^\/api\/functions\/([^/]+)\/samples$/u, ["id"]),
  route("functions.sample.delete", "POST", /^\/api\/functions\/([^/]+)\/samples\/delete$/u, ["id"]),
  route("functions.targets", "GET", /^\/api\/functions\/([^/]+)\/targets$/u, ["id"]),
  route("functions.configure", "POST", /^\/api\/functions\/([^/]+)\/configure$/u, ["id"]),
  route("functions.usages", "GET", /^\/api\/functions\/([^/]+)\/usages$/u, ["id"]),
] as const satisfies readonly FunctionsHttpRouteDefinition[];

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
      const params = Object.fromEntries((binding.param_names ?? []).map((name, index) => {
        const raw = matched[index + 1] ?? "";
        try {
          return [name, decodeURIComponent(raw)];
        } catch {
          return [name, ""];
        }
      }));
      return binding.handle({ params, request });
    }
    return null;
  }
}

/** HTTP names remain stable; all rule business calls enter the registered service. */
export function createFunctionsRouteHandlers(
  options: { actions: BoundActionClient },
): Record<string, FunctionsHttpRouteHandler> {
  const call = (definition: ActionDefinition, args: (context: FunctionsHttpRouteContext) => unknown): FunctionsHttpRouteHandler =>
    async context => ({ status: 200, body: await options.actions.invoke(definition, args(context)) });
  const revision = ({ params, request }: FunctionsHttpRouteContext) => ({ ...request.body, id: params.id });
  return {
    "functions.list": call(functionAuthoringActions.list, () => ({})),
    "functions.create": call(functionAuthoringActions.create, ({ request }) => request.body),
    "functions.catalog": call(functionContextActions.catalog, () => ({})),
    "functions.published": call(functionsActions.list, () => ({})),
    "functions.get": call(functionAuthoringActions.get, ({ params }) => ({ id: params.id })),
    "functions.update": call(functionAuthoringActions.update, ({ params, request }) => ({ id: params.id, patch: request.body })),
    "functions.preview": call(functionAuthoringActions.preview, revision),
    "functions.delete": call(functionAuthoringActions.delete, revision),
    "functions.sample.add": call(functionAuthoringActions.addSample, revision),
    "functions.sample.delete": call(functionAuthoringActions.removeSample, revision),
    "functions.targets": call(functionContextActions.targets, ({ params }) => ({ id: params.id })),
    "functions.configure": call(functionContextActions.configure, ({ params, request }) => ({ ...request.body, id: params.id })),
    "functions.usages": call(functionContextActions.usages, ({ params }) => ({ id: params.id })),
  };
}
