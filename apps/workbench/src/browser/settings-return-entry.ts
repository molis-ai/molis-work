import { createSettingsReturn } from "./settings-return.js";

/** The settings owner is installed once in the workbench document. */
declare global {
  var molisWorkSettingsReturn: typeof createSettingsReturn | undefined;
}
globalThis.molisWorkSettingsReturn = createSettingsReturn;
