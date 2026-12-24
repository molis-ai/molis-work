import type { ActionView } from "./actions.js";
import { IMAGE_GENERATION_PROTOCOL } from "./plugin-role-state-specs.js";

/** The permissions of an action whose work goes through a service that reaches beyond this computer. */
const NETWORK_PERMISSIONS: ReadonlySet<string> = new Set([
  "materials:fetch", "connections:use", "sources:read_repository", "sources:pull_public_feed", "sources:pull_query", "sources:pull_connector",
  "web_search:query", "local:network",
]);

/**
 * Whether calling this action may reach beyond this computer, from its own declaration (115-2): it sends out, says it is `external`, uses an
 * account of the person's, declares the image-generation role, belongs to an outside MCP server, or needs a service that does. A plugin's
 * code reaches the network only through those services. A model call is not counted: the round itself is one.
 */
export function actionReachesNetwork(view: Pick<ActionView, "action" | "provider">): boolean {
  const { action, provider } = view;
  const generatesImages = action.input_type === IMAGE_GENERATION_PROTOCOL.generate.input_type
    && action.output_type === IMAGE_GENERATION_PROTOCOL.generate.output_type;
  return action.effect === "external_send" || action.external === true || action.account !== undefined || generatesImages || provider.kind === "mcp"
    || action.permissions.some(permission => NETWORK_PERMISSIONS.has(permission));
}
