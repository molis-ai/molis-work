import "./test-mode.js";
import { MolisWorkProjectCatalog } from "../../apps/local-host/src/project-catalog.ts";
import { MolisWorkLocalHost } from "../../apps/local-host/src/project-host.ts";

/** The broker and its Host use the same source modules. Global settings open personal space on the first OAuth request. */
export function oauthHost(homeDirectory: string) {
  const host = new MolisWorkLocalHost({ homeDirectory, completeText: null });
  host.configurePersonalPlanning(homeDirectory, host.ensureWebCatalog(homeDirectory, options => MolisWorkProjectCatalog.open(options)).withCatalog);
  return host;
}
