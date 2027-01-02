import { buildSync, transformSync } from "esbuild";
import { fileURLToPath } from "node:url";
import { runInNewContext, type Context } from "node:vm";

import type { PanelLifetime } from "../../apps/workbench/src/browser/settings/elements.js";

/** A cached settings section leaves the document between visits. */
export function cachedPanel(root: { isConnected: boolean }) {
  let page: PanelLifetime | undefined;
  return {
    retain(lifetime: PanelLifetime) { page = lifetime; },
    hide() { root.isConnected = false; },
    show() { root.isConnected = true; page?.onShow?.(); },
    close() { page?.dispose(); },
  };
}

const bundles = new Map<string, string>();

/** Evaluate browser exports with the test document, including imports and module-local state. */
export function browserBundle(path: string) {
  let code = bundles.get(path);
  if (!code) {
    const entry = fileURLToPath(new URL(`../../apps/workbench/src/${path}.ts`, import.meta.url));
    const result = buildSync({
      entryPoints: [entry],
      bundle: true,
      platform: "browser",
      format: "iife",
      globalName: "entry",
      write: false,
    });
    code = `(() => {${result.outputFiles[0]!.text}\nreturn entry;})()`;
    bundles.set(path, code);
  }
  return code;
}
export function browserExport(path: string, name: string) {
  return `(${browserBundle("browser/" + path)}.${name})`;
}
export function browserModule(path: string, realm: Context = {}) {
  return runInNewContext(browserBundle("browser/" + path), realm);
}

/** VM tests load the served ES module without starting a second browser. */
export function settingsModule(source: string) {
  const code = transformSync(source, { format: "iife", globalName: "client" }).code;
  return `(() => {${code}\nreturn client;})()`;
}
