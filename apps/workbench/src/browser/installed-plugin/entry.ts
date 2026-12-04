/**
 * The page of an installed code package that ships no `client.mjs`: it has nothing of its own to draw, so the frame mounts this empty page
 * and reports it ready. A package with page code is mounted from its own module instead (`parent.ts` `codeClientModule`). Served as
 * `/assets/molis-work-plugins/installed-plugin.js` (`installed-plugin/client-asset.ts`).
 */
globalThis.molisWorkbenchPluginFactories ||= {};
globalThis.molisWorkbenchPluginFactories["installed-plugin"] = () => undefined;
