import type { HostActionClients } from "./project-host-ports.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { observationActions, type ObservationReportInput } from "@molis-ai/molis-work-contracts/services/observation";
import { readNativePluginJsonBody } from "./native-plugin-http.js";
import { sendLocalWebJson as json, sendLocalWebRefusal, sendMethodNotAllowed } from "./web-http.js";
import { webEntryDoor } from "./web-entry-actions.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";

/**
 * The shell's only way to report its UI stages (specs/observation-collection/contract-design.md §4): the workbench's own route issues one
 * entry credential per request, and `observation.report@1` serves a `user` call only with it. A plugin page, another route or a hand-made
 * `user` call carries none and is refused (`S-observation-records`).
 */
export const observationShellDoor = webEntryDoor<null>("observation:ui");

const ROUTE = "/api/observation/ui";
/** The route reads at most one report's worth of body; the action's own limits still apply. */
const MAX_BODY_BYTES = 1_200_000;

/** Under a project's address (`/projects/<id>/api/observation/ui`) the stages are that project's; under the Home's they belong to none. */
export async function handleObservationShellHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: HostActionClients, reference?: LocalHostProjectReference): Promise<boolean> {
  if (url.pathname !== ROUTE) return false;
  if (request.method !== "POST") { sendMethodNotAllowed(response, ["POST"]); return true; }
  try {
    // The action checks the shape against its schema before its handler runs; only `facts` is taken from the body.
    const body = await readNativePluginJsonBody(request, MAX_BODY_BYTES), input = { facts: body.facts } as ObservationReportInput;
    json(response, 200, await observationShellDoor.invoke({ host, request, entry: null, ...(reference ? { reference } : {}) }, observationActions.report, input));
  } catch (error) {
    sendLocalWebRefusal(response, error);
  }
  return true;
}
