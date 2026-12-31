import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostLog, UI_LANGUAGE_PREVIEW_HEADER } from "@molis-ai/molis-work-host-base";
import { readStorageSpace } from "@molis-ai/molis-work-storage";
import { defaultNavigationPinSeed, readNavigationPins } from "./navigation-pins-store.js";
import { effectivePageDirectory } from "./plugin-directory.js";
import { readProjectArrival } from "./project-arrival.js";
import { workbenchStylesheetSent } from "./web-assets.js";
import type { ProjectRequestContext } from "./web-project-context.js";
import { cachedMolisWorkWebView, type MolisWorkWebView } from "./web-routing.js";

/**
 * The first part of a project's page, sent before the project opens: opening it starts its plugins, which takes seconds, and all the person
 * saw meanwhile was the page they had left. It says only what the catalog, the Manifests and the list's own memory say. The second part is
 * the page itself (`web-project-pages.ts`), or, where the project did not open, a reload that is answered whole: with its status and its reason.
 */
const begun = new WeakSet<ProjectRequestContext["response"]>();
/** A browser asks for the stylesheet as soon as it reads the head, also for one it has kept. One that never asks holds the project this long. */
const STYLED_WITHIN_MS = 400;

/** Projects that did not open after their first part was sent. */
const whole = new Set<string>();

export const pageHeaders = (csp: string) => ({ "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": csp,
  "x-content-type-options": "nosniff", "referrer-policy": "same-origin" });

/** Whether this page's first part went out already. */
export const projectPageBegun = (response: ProjectRequestContext["response"]): boolean => begun.has(response);

/** Whether the project's home had something on it when the list last kept its line. */
export function homeHasRows(home: string | undefined, projectId: string | undefined): boolean {
  if (!home || !projectId || projectId === PERSONAL_SPACE_PROJECT_ID) return false;
  const line = readProjectArrival(home).projects[projectId]?.line;
  return Boolean(line && (line.now || line.past || line.rows.length));
}

/** Only a person's own visit to the project's front page, and only while its plugins do not run: something else may have opened the project alone. */
async function opensNow({ request, url, options, serverOptions, localHost, hostReference }: ProjectRequestContext): Promise<boolean> {
  if (request.method !== "GET" || url.pathname !== "/" || url.search || !options.project || !serverOptions.homeDirectory) return false;
  if (request.headers["sec-fetch-dest"] !== "document" || request.headers[UI_LANGUAGE_PREVIEW_HEADER] !== undefined) return false;
  // Whether a member may still see a team's project is settled as it opens.
  if (readStorageSpace(serverOptions.homeDirectory)?.kind === "team") return false;
  return !await localHost.projectPluginsUp(hostReference);
}

export async function beginProjectPage(context: ProjectRequestContext): Promise<false> {
  const { response, options, serverOptions, composition, webViewCache, controlToken, hostReference, shownPluginSelection } = context, home = serverOptions.homeDirectory;
  if (!await opensNow(context) || whole.delete(hostReference.storage_key)) return false;
  let html: string;
  try {
    const { shown, revision } = await shownPluginSelection(options.projectId, true);
    const view: MolisWorkWebView = { ...cachedMolisWorkWebView(webViewCache, options), shown_plugins: shown, project_plugin_revision: revision,
      plugin_directory: effectivePageDirectory(options.projectId, home), home_rows: homeHasRows(home, options.projectId),
      pinned_plugins: readNavigationPins(home!, () => defaultNavigationPinSeed(effectivePageDirectory(undefined, home))) };
    html = composition.workbenchRenderer.renderMolisWorkWeb(view, controlToken, undefined, "opening");
  } catch (error) {
    // The page itself meets the same trouble and says it.
    hostLog.warn("projects", "opening_not_shown", error, { project_id: options.projectId });
    return false;
  }
  if (response.destroyed) return false;
  begun.add(response);
  response.writeHead(200, pageHeaders(composition.PAGE_CSP));
  // Opening holds the process for long stretches, and the browser would wait for its stylesheet through them.
  const styled = workbenchStylesheetSent(response, STYLED_WITHIN_MS);
  response.write(html);
  await styled;
  return false;
}

/** The project did not open: this document ends by asking for the page again, and that is answered whole. */
export function endUnopenedPage({ response, options, hostReference }: ProjectRequestContext, error?: unknown): void {
  if (response.writableEnded || response.destroyed) return;
  whole.add(hostReference.storage_key);
  if (error) hostLog.warn("projects", "project_not_opened", error, { project_id: options.projectId });
  response.end("<script>location.replace(location.href)</script></body></html>");
}
