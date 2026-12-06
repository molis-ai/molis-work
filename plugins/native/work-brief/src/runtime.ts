/**
 * The plugin's runtime entry: its server code alone, which the build bundles into the code package every plugin runs from (`index.mjs`,
 * `apps/local-host/tooling/build-builtin-plugins.mjs`). The default export makes one definition per running instance.
 */
export { createWorkBriefPlugin as default } from "./plugin.js";
