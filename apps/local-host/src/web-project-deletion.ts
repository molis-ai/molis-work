import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {handleProjectRecycleHttp} from './web-project-recycle.js';
import type { IncomingMessage, ServerResponse } from "node:http";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { decodeLocalWebPathPart, readLocalWebBody as readBody, respondLocalWebRefusal, sendLocalWebJson as sendJson } from "./web-http.js";
import { projectDeletedHooksFor } from "./project-deleted-hooks.js";
import { namedProjectDataLabel, ownerLabel } from "./project-deletion-words.js";
import { isPluginUuid, PLUGIN_LIBRARIES_DIRECTORY } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { homeInstallationDirectory } from "./effective-plugin-manifests.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { registeredBuiltinText } from "./ui-text-provider.js";
export { ownerLabel };
import { resolveConfiguredHome } from "./product-home.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { ProjectDeletionService, type ProjectDeletionPorts } from "./project-deletion-service.js";

/** Both the Settings HTML and the existing output-folder read use this Home's current, ordered owners. */
export function projectDeletionLabels(home: string, projectId?: string) {
  const labels = projectDeletedHooksFor(home).owners().flatMap(owner => owner.label ? [{ owner_id: owner.id, label: ownerLabel(owner) }] : []);
  if (!projectId) return labels;
  // A removed plugin can still own a library. Resolve names from declarations, discover data from this partition only.
  const root = partitionRoot(home, projectId), libraries = join(root, PLUGIN_LIBRARIES_DIRECTORY);
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory() || !lstatSync(libraries, { throwIfNoEntry: false })?.isDirectory()) return labels;
  const listed = new Set(labels.map(item => item.owner_id));
  const others = readdirSync(libraries, { withFileTypes: true }).filter(file => file.isFile() && file.name.endsWith(".db"))
    .map(file => file.name.slice(0, -3)).filter(id => isPluginUuid(id) && !listed.has(id));
  if (!others.length) return labels;
  const installations = homeInstallationDirectory(home), packages = new PluginPackageStore(home);
  for (const id of others.sort()) {
    const entry = installations.get(id);
    // A library can outlive the running page. Read the declaration and its words together without starting the plugin.
    const release = entry?.source === "installed" && entry.record && entry.manifest ? packages.installedDeclaration(entry.record) : undefined;
    const manifest = entry?.source === "builtin" ? entry.manifest : release?.manifest;
    const label = manifest ? namedProjectDataLabel("workbench.project-deletion.partition", manifest,
      release?.localePacks ?? registeredBuiltinText(manifest)).readLabel()
      : uiText.text("workbench.project-deletion.retained-plugin", { id });
    labels.push({ owner_id: id, label });
  }
  return labels;
}

/** How the settings page hears a refused or failed deletion: the answer every Host exit gives a failure, chosen by its kind (SDK `actionErrorResponse`), so a missing project is the not-found 404 and a live terminal the 409. */
export function sendDeletionFailure(response: ServerResponse, error: unknown): void {
  respondLocalWebRefusal({ respond: (status, body) => sendJson(response, status, body) }, error);
}

/**
 * The project deletion routes: what the confirmation dialog lists, and the deletion itself with the receipt it returns
 * (the owners of project data clear their part after the catalog commits, and a receipt that is not complete is retried
 * by sending the same deletion again).
 */
export function createProjectDeletionHttp(withMolisWorkProjectCatalog: LocalWebCatalogRunner) {
  return async function handle(request: IncomingMessage, response: ServerResponse, url: URL, homeDirectory: string | undefined, deletionPorts: ProjectDeletionPorts): Promise<boolean> {
    if(await handleProjectRecycleHttp(request,response,url,homeDirectory??resolveConfiguredHome(),withMolisWorkProjectCatalog,deletionPorts))return true;
    const scopeMatch = url.pathname.match(/^\/api\/settings\/projects\/([^/]+)\/delete-scope$/);
    if (request.method === "GET" && scopeMatch) {
      // Every owner of project data in this Home that names itself, in the person's language.
      const projectId = decodeLocalWebPathPart(scopeMatch[1]);
      try {
        // Whether the dialog asks about the files in the default location: only when it has some (§3 「永久删除怎么做」).
        const defaultOutput = await withMolisWorkProjectCatalog({ homeDirectory }, catalog => catalog.projectDeletion.outputContents(projectId));
        const owners = projectDeletionLabels(homeDirectory ?? resolveConfiguredHome(), projectId);
        sendJson(response, 200, { project_id: projectId, owners, default_output: defaultOutput });
      } catch (error) {
        sendDeletionFailure(response, error);
      }
      return true;
    }
    const projectDeleteMatch = url.pathname.match(/^\/api\/settings\/projects\/([^/]+)\/delete$/);
    if (request.method === "POST" && projectDeleteMatch) {
      const body = await readBody(request);
      const deletionKey = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
      if (body.delete_confirmed !== true || deletionKey.length < 8 || deletionKey.length > 200) {
        sendJson(response, 400, { error: uiText.text("workbench.project-deletion.confirm-project-deletion-provide-valid-deletion-request-key") });
        return true;
      }
      // Only this page asks the person what happens to the files in the default location; nothing else is taken (SSC-23).
      if (body.output_files !== undefined && body.output_files !== "keep" && body.output_files !== "delete") {
        sendJson(response, 400, { error: uiText.text("workbench.project-deletion.files-default-output-folder-can-only-be-kept") });
        return true;
      }
      try {
        const result = await new ProjectDeletionService(withMolisWorkProjectCatalog, deletionPorts).deleteProject(homeDirectory, {
          project_id: decodeLocalWebPathPart(projectDeleteMatch[1]),
          actor_id: LOCAL_PERSON_ACTOR_ID,
          delete_confirmed: true,
          idempotency_key: deletionKey,
          output_files: body.output_files === "delete" ? "delete" : "keep",
        });
        sendJson(response, 200, result);
      } catch (error) {
        sendDeletionFailure(response, error);
      }
      return true;
    }
    return false;
  };
}
