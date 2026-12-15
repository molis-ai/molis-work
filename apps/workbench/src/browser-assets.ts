export { STYLES } from "./styles/base.js";
export { MORE_STYLES } from "./styles/workbench.js";
export { RESPONSIVE_STYLES } from "./styles/responsive.js";
export { ONBOARDING_DISMISS_CLIENT_SCRIPT } from "./scripts/control.js";
export {
  PROJECT_GUIDANCE_SETTINGS_STYLES,
  SETTINGS_STYLES,
  SETTINGS_IA_NAV_STYLES,
} from "./styles/settings.js";
export {
  SETTINGS_CLIENT_SCRIPT,
  PLUGIN_SETTINGS_EDITOR,
  SETTINGS_PLUGIN_FRAME_CLIENT_SCRIPT,
  RUNTIME_PLAN_CLIENT_SCRIPT,
} from "./scripts/settings.js";
export { WEB_SERVICE_SETTINGS_SCRIPT } from "./scripts/settings-web-service.js";

import { ASSISTANT_CLIENT } from "./scripts/client/assistant-island.js";
import { CLIENT_BOOTSTRAP_SCRIPT } from "./scripts/client/bootstrap.js";
import { CLIENT_DOCUMENTS_STATE_SCRIPT } from "./scripts/client/documents-state.js";
import { CLIENT_EDITING_GRAPH_SCRIPT } from "./scripts/client/editing-graph.js";
import { CLIENT_EVENTS_ACCESSIBILITY_SCRIPT } from "./scripts/client/events-accessibility.js";
import { CLIENT_EVENTS_PRIMARY_SCRIPT } from "./scripts/client/events-primary.js";
import { CLIENT_EVENTS_SECONDARY_SCRIPT } from "./scripts/client/events-secondary.js";
import { CLIENT_INITIALIZATION_SCRIPT } from "./scripts/client/initialization.js";
import { CLIENT_NAVIGATION_SURFACES_SCRIPT } from "./scripts/client/navigation-surfaces.js";
import { CLIENT_REFRESH_DECISIONS_SCRIPT } from "./scripts/client/refresh-decisions.js";
import { SETTINGS_RETURN_CLIENT_SCRIPT } from "./scripts/client/settings-return.js";

/** Stable concatenation order preserves the existing browser program byte for byte. */
export const CLIENT_SCRIPT = [
  "\n",
  SETTINGS_RETURN_CLIENT_SCRIPT,
  "\n",
  ASSISTANT_CLIENT,
  CLIENT_BOOTSTRAP_SCRIPT,
  CLIENT_NAVIGATION_SURFACES_SCRIPT,
  CLIENT_EDITING_GRAPH_SCRIPT,
  CLIENT_DOCUMENTS_STATE_SCRIPT,
  CLIENT_REFRESH_DECISIONS_SCRIPT,
  CLIENT_EVENTS_PRIMARY_SCRIPT,
  CLIENT_EVENTS_SECONDARY_SCRIPT,
  CLIENT_EVENTS_ACCESSIBILITY_SCRIPT,
  CLIENT_INITIALIZATION_SCRIPT,
].join("");
