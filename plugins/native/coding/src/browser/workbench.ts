import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { UiPageWorkspaces, UiPageReviews, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
const GIT_PLUGIN_ID = "920e5488-c8d1-41dc-a336-5bcfd3581a69";
import type { CodingHost } from "./main/host.js";
import { mountCodingDirectory } from "./main/directory-mount.js";
import { mountCodingSubtask } from "./subtask-conversation.js";
import { mountCoding } from "./main/mount.js";
import { mountCodingSettings } from "./settings/mcp.js";

/** What Git's client hands back; it reads through its own plugin's routes. */
interface CompanionBrowser {
  refresh?(): Promise<void> | void;
  /** Shows another of the project's folders: which one Coding's panel shows is the page's own state. */
  browse?(workspaceId: string): void;
  offerCommitDraft(workspaceId: string, message: string): Promise<"applied" | "suggested">;
  show?(face: string): boolean | void;
}

/** A companion plugin's client, as the workbench lends it via `manifest.ui.embedded_plugins`: it mounts on the ports of the panel it is given. */
type CompanionClient = (ports: { readonly root: Element; readonly openResult: () => void; readonly closeResult: () => void; readonly onWorkspaceSelected?: (workspaceId: string) => void }) => CompanionBrowser | null;

/**
 * What the workbench hands Coding's bundle when it mounts a root: the shell's ports, the embedded Git client declared
 * in `manifest.ui.embedded_plugins` (`clients`), and the Host's review actions (`reviews`).
 */
export interface CodingWorkbenchHost extends Pick<UiPluginClientHost, "onRefresh" | "invalidate" | "showToast" | "scope"> {
  readonly root: Element;
  readonly mountPluginClient: CodingHost["mountPluginClient"];
  /** What a page says when the router refused a read for who-may-read reasons; empty for any other failure. */
  readonly readRefusal?: CodingHost["readRefusal"];
  /** The Manifest identity this page runs under, and a path under it in the current project. */
  readonly pluginId: string;
  readonly pluginRoute: CodingHost["pluginRoute"];
  readonly confirm: CodingHost["confirm"];
  readonly interaction: CodingHost["interaction"];
  readonly receipts: CodingHost["receipts"];
  readonly openItem?: (plugin: string, id: string, title?: string) => void;
  readonly openBeside?: (plugin: string, id: string, title?: string) => void;
  readonly openPlugin?: (plugin: string) => void;
  readonly surfaceFor?: CodingHost["surfaceFor"];
  readonly hideDirectory?: () => void;
  readonly workspaces: UiPageWorkspaces;
  readonly clients: Readonly<Record<string, CompanionClient | undefined>>;
  readonly invokeAction: CodingHost["invokeAction"];
  readonly reviews: UiPageReviews<Element>;
  readonly view: CodingHost["view"];
  readonly drafts: CodingHost["drafts"];
  readonly returns: CodingHost["returns"];
}

/**
 * Mounts Coding's page: its own client (src/browser/main) with the Git panel, which the workbench lends as `host.clients`
 * (its own bundle, loaded beside this one); the files face is Coding's own (main/files-face.ts). Built with esbuild into `dist/workbench-bundle.js` (src/workbench-client.ts reads it).
 */
export function codingWorkbench(host: CodingWorkbenchHost): void {
  const codingRoot = (host.root.matches("[data-coding-workbench]") ? host.root : host.root.querySelector("[data-coding-workbench]")) as HTMLElement | null;
  if (!codingRoot) {
    const settings = (host.root.matches("[data-coding-settings]") ? host.root : host.root.querySelector("[data-coding-settings]")) as HTMLElement | null;
    if (settings) { mountCodingSettings(host, settings); return; }
    const directory = host.root.matches("[data-coding-directory]") ? host.root : host.root.querySelector("[data-coding-directory]");
    if (directory) mountCodingDirectory({ ...host, root: directory });
    return;
  }
  if (host.view.task) { mountCodingSubtask(host); return; }
  const { mountPluginClient, readRefusal, pluginId, pluginRoute, confirm, clients } = host;
  // What every client mounted here gets besides its own ports.
  const lent = { mountPluginClient, readRefusal, pluginId, pluginRoute, confirm, showToast: host.showToast };
  const showReviews = (element: Element, refs: readonly { readonly run_id: string }[], sessionId?: string | null, workspaceId?: string | null,
    query?: { runSession?: string; limit?: number }, control?: { signal?: AbortSignal }) => host.reviews.show(element,
    { runIds: refs.map(ref => ref.run_id), sessionId, workspaceId, ...query }, { signal: control?.signal });
  const openCompanionResult = () => {
    codingRoot.dataset.codingResults = "true";
    codingRoot.dataset.companionOpen = "true";
  };
  const closeCompanionResult = () => {
    delete codingRoot.dataset.companionOpen;
    codingRoot.dataset.codingResults = "false";
  };
  const gitBrowser: CompanionBrowser | null = clients[GIT_PLUGIN_ID]?.({ root: codingRoot,
    openResult: openCompanionResult, closeResult: closeCompanionResult }) ?? null;
  mountCoding({ ...lent, onRefresh: host.onRefresh, view: host.view, interaction: host.interaction, receipts: host.receipts, drafts: host.drafts, returns: host.returns,
    revealTask: () => { if (matchMedia("(max-width: 600px)").matches) host.hideDirectory?.(); closeCompanionResult(); },
    onDirectoryFace: (face: string) => { gitBrowser?.show?.(face); },
    showReviews,
    addWorkspace: (workspacePath: string) => host.workspaces.add(workspacePath),
    readInstructions: () => host.workspaces.readInstructions(),
    offerCommitDraft: (id, message) => {
      if (!gitBrowser) return Promise.reject(new Error(globalThis.t.text("coding.commit.git-unavailable")));
      return gitBrowser.offerCommitDraft(id, message);
    },
    selectWorkspace: async (id: string) => { gitBrowser?.browse?.(id); }, invokeAction: host.invokeAction,
    openItem: (plugin: string, id: string, title?: string) => host.openItem?.(plugin, id, title),
    openBeside: (plugin: string, id: string, title?: string) => host.openBeside?.(plugin, id, title),
    surfaceFor: host.surfaceFor,
  });
}
