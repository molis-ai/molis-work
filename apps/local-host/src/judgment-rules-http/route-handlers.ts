import { functionsActions, functionAuthoringActions, functionContextActions } from "@molis-ai/molis-work-module-judgment-rules";
import type { ActionDefinition, BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FunctionsHttpRouteContext, FunctionsHttpRouteHandler } from "./routes.js";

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
    "functions.update": call(functionAuthoringActions.update, ({ params, request }) => {
      // Undoing a delete saves the whole rule back under its id (`definition`); every other save is a patch.
      const { definition, ...patch } = request.body;
      return definition === undefined ? { id: params.id, patch } : { id: params.id, definition };
    }),
    "functions.preview": call(functionAuthoringActions.preview, revision),
    "functions.delete": call(functionAuthoringActions.delete, revision),
    "functions.sample.add": call(functionAuthoringActions.addSample, revision),
    "functions.sample.delete": call(functionAuthoringActions.removeSample, revision),
    "functions.targets": call(functionContextActions.targets, ({ params }) => ({ id: params.id })),
    "functions.configure": call(functionContextActions.configure, ({ params, request }) => ({ ...request.body, id: params.id })),
    "functions.usages": call(functionContextActions.usages, ({ params }) => ({ id: params.id })),
  };
}
