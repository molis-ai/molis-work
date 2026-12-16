import { readFileSync } from "node:fs";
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

import { CONTEXT_TOOLBAR_CLIENT_SCRIPT, FILE_PREVIEW_CLIENT_SCRIPT, INPUT_RECEIPTS_CLIENT_SCRIPT, INTERACTION_CLIENT_SCRIPT_TYPED_DATES } from "@molis-ai/molis-work-design-system";
import { FRAME_VISIBILITY_RELAY_SCRIPT, UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { deferredSurfaceClients } from "./plugin-workbench.js";
import { CONNECTORS_SETTINGS_CLIENT_SCRIPT } from "./scripts/connectors-settings.js";

const shell = readFileSync(new URL("./shell-client.js", import.meta.url), "utf8").trim();
const packs = deferredSurfaceClients().map(({ id, plugin_id, bundle, assets }) => ({ id, plugin_id, bundle, assets }));

/** Only the host catalog and other packages' browser factories need to cross the build boundary. */
export const CLIENT_SCRIPT = `
;${shell}({
  mountPluginClient: (${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT})(),
  relay() { ${FRAME_VISIBILITY_RELAY_SCRIPT} },
  renderFilePreview: (() => { ${FILE_PREVIEW_CLIENT_SCRIPT} return renderFilePreview; })(),
  interaction: (${INTERACTION_CLIENT_SCRIPT_TYPED_DATES}), receipts: (${INPUT_RECEIPTS_CLIENT_SCRIPT}),
  toolbar: (${CONTEXT_TOOLBAR_CLIENT_SCRIPT}),
  connectors() { ${CONNECTORS_SETTINGS_CLIENT_SCRIPT} },
  packs: ${JSON.stringify(packs)}
});
`;
