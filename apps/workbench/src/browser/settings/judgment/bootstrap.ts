import { ownPage, type SettingsPage } from "../elements.js";
import type { Host } from "./context.js";
import type { mountRules } from "./entry.js";

declare global {
  var molisWorkBindFunctionsRules: (root: Document | HTMLElement, page?: SettingsPage) => void;
}

// Use the selected project's consumers for global rules, including in an embedded settings section.
export function installRules(mount: typeof mountRules) {
  const bind = (root: Document | HTMLElement, page = ownPage) => {
    const project = page.address().searchParams.get("project");
    const api: Host["api"] = project
      ? (path, method, body) =>
          molisWorkRequest("/projects/" + encodeURIComponent(project) + path, {
            method,
            body,
            fallback: globalThis.t.text("workbench.bootstrap.request-failed"),
          })
      : null;
    mount({ api, root, page });
  };
  globalThis.molisWorkBindFunctionsRules = bind;
  bind(document);
}
