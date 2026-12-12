import type { IncomingMessage, ServerResponse } from "node:http";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { markProjectOpened, pruneProjectArrival } from "./project-arrival.js";
import { isTopLevelNavigation } from "./web-http.js";
import { UI_LANGUAGE_PREVIEW_HEADER } from "./web-ui-preference.js";

/**
 * Settings are part of the workbench (specs/artifact-positioning S6, S6b). A settings address opened
 * directly (the address bar, a bookmark, a reload) opens the project's workbench with that page in its settings; the
 * workbench itself and its scripts read the same addresses with `fetch`, which a page request never is.
 */
const SETTINGS_PATH = /^\/settings(\/|$)/;

/** Global settings pages whose `project` is the scope they show, so it stays in the page's address. */
const SCOPED_SETTINGS_PATHS: ReadonlySet<string> = new Set(["/settings/authorizations", "/settings/assistant", "/settings/library", "/settings/judgment-rules",
  "/settings/history", "/settings/connections", "/settings/runtimes"]);

/** `settingsPrefix` is the project's prefix for one of its own settings pages, empty for a global one. */
function sendToWorkbench(response: ServerResponse, routePrefix: string, settingsPrefix: string, asked: URL): void {
  if (!SCOPED_SETTINGS_PATHS.has(asked.pathname)) asked.searchParams.delete("project");
  const settingsPath = encodeURIComponent(settingsPrefix + asked.pathname + asked.search + asked.hash);
  response.writeHead(302, { location: `${routePrefix}/?settingsPath=${settingsPath}`, "cache-control": "no-store" });
  response.end();
}

/** A person arriving at one of a project's pages: its own page is what the chooser remembers it by; one of its settings
 * pages opens in its workbench. True when the response was sent. */
export function arriveAtProjectPage(request: IncomingMessage, response: ServerResponse, url: URL,
  project: { project_id: string; routePrefix: string } | null, homeDirectory: string | undefined): boolean {
  if (!project) return false;
  if (request.headers[UI_LANGUAGE_PREVIEW_HEADER] !== undefined) return false;
  if (request.method === "GET" && url.pathname === "/" && !url.searchParams.has("workbenchPane") && url.searchParams.get("embed") !== "1"
    && (request.headers["sec-fetch-dest"] ?? "document") === "document") markProjectOpened(homeDirectory, project.project_id);
  if (!isTopLevelNavigation(request) || !SETTINGS_PATH.test(url.pathname) || url.searchParams.get("embed") === "1") return false;
  sendToWorkbench(response, project.routePrefix, project.routePrefix, new URL(url));
  return true;
}

/** The old settings addresses and where each leads now (the workbench's `MOVED_SETTINGS_ADDRESSES`, read from the settings registry). */
export type MovedSettingsAddresses = Readonly<Record<string, { readonly path: string; readonly query: Readonly<Record<string, string>> }>>;

/** Global settings addresses that lead elsewhere (the registry's `moved`). A settings page opened
 * directly opens in the workbench of the project it names, or else the one last opened; with no project yet there is
 * no workbench, and the page itself is shown. True when the response was sent. */
export async function redirectSettingsAddress(request: IncomingMessage, response: ServerResponse, url: URL,
  homeDirectory: string | undefined, projects: () => Promise<readonly { project_id: string }[]>,
  movedAddresses: MovedSettingsAddresses): Promise<boolean> {
  const moved = Object.hasOwn(movedAddresses, url.pathname) ? movedAddresses[url.pathname] : undefined;
  if (request.method === "GET" && moved) {
    for (const [name, value] of Object.entries(moved.query)) url.searchParams.set(name, value);
    response.writeHead(302, { location: `${moved.path}${url.search}`, "cache-control": "no-store" });
    response.end();
    return true;
  }
  if (!homeDirectory || !isTopLevelNavigation(request) || !SETTINGS_PATH.test(url.pathname)) return false;
  // The desktop's two OS switches require this exact top-level document (RES-11, S-14).
  // The query only selects the existing page. The native bridge still checks the window, origin and path.
  if (url.pathname === "/settings/update" && url.searchParams.get("desktop") === "running") return false;
  const known = await projects();
  const last = pruneProjectArrival(homeDirectory, new Set(known.map((project) => project.project_id))).last_project_id;
  // A named place or the one last opened may be the personal space; with neither, the first of the person's projects (batch 106: every
  // Home has the personal space, and one nobody opened yet is not where a settings page lands).
  const target = known.find((project) => project.project_id === url.searchParams.get("project"))
    ?? known.find((project) => project.project_id === last) ?? known.find((project) => project.project_id !== PERSONAL_SPACE_PROJECT_ID);
  if (!target) return false;
  sendToWorkbench(response, `/projects/${encodeURIComponent(target.project_id)}`, "", new URL(url));
  return true;
}
