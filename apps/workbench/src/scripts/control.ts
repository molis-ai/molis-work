import { readFileSync } from "node:fs";
import { UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";

const readDist = (file: string, trim = false): string => {
  const text = readFileSync(new URL("../../dist/" + file, import.meta.url), "utf8");
  return trim ? text.trim() : text;
};

/** Built from the type-checked browser entry, before the workbench client is assembled. */
export const PERSONAL_ACCOUNT_CLIENT_SCRIPT = readDist("scripts/personal-account-client.js");

export const SESSION_CLIENT_SCRIPT = PERSONAL_ACCOUNT_CLIENT_SCRIPT + readDist("shell-subscribe.js");

export const CONTROL_CLIENT_SCRIPT = UI_REQUEST_CLIENT_SCRIPT + SESSION_CLIENT_SCRIPT;

export const ONBOARDING_DISMISS_CLIENT_SCRIPT = readDist("onboarding-dismiss.js");

/** Bundled browser programs for owner-unavailable copy, runtime panel, and automation/capability loaders. */
export const OWNER_UNAVAILABLE_COPY_CLIENT_SCRIPT = readDist("owner-unavailable-copy-client.js");
export const RUNTIME_PANEL_CLIENT_SCRIPT = readDist("runtime-panel-client.js");
export const AUTOMATION_RECOMMENDATIONS_LOADER = readDist("automation-open.js", true);
export const CAPABILITY_ASSET_LOADER = readDist("capabilities-loader.js", true);
