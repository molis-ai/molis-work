import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { ActionError, type ActionDefinition, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRuleRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { functionsActions, functionAuthoringActions, functionContextActions, functionNamesakeActions } from "@molis-ai/molis-work-module-judgment-rules";
import type { IncomingMessage, ServerResponse } from "node:http";
import { declaredRuleTitle } from "./judgment-rules-host.js";
import { dispatchNativePluginJsonHttp } from "./native-plugin-http.js";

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

interface FunctionsHttpRouteDefinition {
  readonly route_id: string;
  readonly method: FunctionsHttpRouteRequest["method"];
  readonly pattern: RegExp;
  readonly param_names?: readonly string[];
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

interface FunctionsHttpOptions {
  readonly actions: BoundActionClient;
  readonly homeDirectory?: string;
}

/** The page shows a plugin's rule under the name its plugin gives it in the page's language. The record keeps its own name. */
function withTitles(body: unknown, home: string): unknown {
  const { functions, function: one } = (body ?? {}) as { functions?: readonly JudgmentRuleRecord[]; function?: JudgmentRuleRecord };
  const titled = (record: JudgmentRuleRecord) => {
    const title = declaredRuleTitle(home, record);
    return title ? { ...record, title } : record;
  };
  return { ...(body as object), ...(functions && { functions: functions.map(titled) }), ...(one && { function: titled(one) }) };
}

export async function handleFunctionsHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  options: FunctionsHttpOptions,
): Promise<boolean> {
  return dispatchNativePluginJsonHttp(request, response, url, {
    prefix: "/api/functions",
    async handle(input) {
      try {
        const answer = await dispatchFunctionsHttpRoute(options.actions, input);
        return answer && options.homeDirectory ? { ...answer, body: withTitles(answer.body, options.homeDirectory) } : answer;
      }
      catch (error) {
        if (error instanceof ActionError && error.text_key) return localizeActionErrorResponse(error);
        throw error;
      }
    },
  });
}
