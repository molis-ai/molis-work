import { stageDataInput } from "@molis-ai/molis-work-app-workbench";
import { stageRequestParams } from "@molis-ai/molis-work-plugin-sdk";
import type { ProjectPageRoute } from "./page-routes.js";
/**
 * What each shown plugin's stage is given of the request (T-116): the parameters its `stage_data.input` names, taken from the match of the
 * page route that plugin's own Manifest declares, by project plugin id. Another plugin's route, an unmatched path and a match with a refused
 * parameter give nothing; a parameter the stage does not name, or the route does not declare, is never here. No plugin is named.
 */
export function declaredStageRequests(shown: readonly string[], match: ProjectPageRoute | null): Record<string, Readonly<Record<string, string>>> {
  if (!match || match.rejected || !shown.includes(match.plugin_id)) return {};
  const input = stageDataInput(match.manifest);
  return input ? { [match.plugin_id]: stageRequestParams(input, match.params) } : {};
}
