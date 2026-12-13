import { stageDataInput } from "@molis-ai/molis-work-app-workbench";
import { stageRequestParams, type DeclaredPageRouteMatch } from "@molis-ai/molis-work-plugin-sdk";
import type { StageEntry } from "./project-plugin-stages.js";

/**
 * What each shown plugin's stage is given of the request (T-116): the parameters its `stage_data.input` names, taken from the match of the
 * page route that plugin's own Manifest declares, by plugin UUID. Another plugin's route, an unmatched path and a match with a refused
 * parameter give nothing; a parameter the stage does not name, or the route does not declare, is never here. No plugin is named.
 */
export function declaredStageRequests(shown: readonly string[], match: (DeclaredPageRouteMatch & Pick<StageEntry, "manifest">) | null): Record<string, Readonly<Record<string, string>>> {
  if (!match || match.rejected || match.plugin_id !== match.manifest.plugin_uuid || !shown.includes(match.plugin_id)) return {};
  const input = stageDataInput(match.manifest);
  return input ? { [match.plugin_id]: stageRequestParams(input, match.params) } : {};
}
