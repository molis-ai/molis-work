import { bindAuthorizationSettings } from "../settings/authorizations/bind.js";
import { openAutomation } from "./automation.js";

globalThis.molisWorkBindAuthorizationSettings = bindAuthorizationSettings;
bindAuthorizationSettings();
globalThis.molisWorkOpenAutomation = openAutomation;
