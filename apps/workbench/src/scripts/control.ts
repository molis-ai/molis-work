import { readFileSync } from "node:fs";
import { UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { PERSONAL_ACCOUNT_CLIENT_SCRIPT } from "./personal-account.js";

export const SESSION_CLIENT_SCRIPT = PERSONAL_ACCOUNT_CLIENT_SCRIPT +
  readFileSync(new URL("../../dist/shell-subscribe.js", import.meta.url), "utf8");

export const CONTROL_CLIENT_SCRIPT = UI_REQUEST_CLIENT_SCRIPT + SESSION_CLIENT_SCRIPT;

export const ONBOARDING_DISMISS_CLIENT_SCRIPT = readFileSync(new URL("../../dist/onboarding-dismiss.js", import.meta.url), "utf8");
