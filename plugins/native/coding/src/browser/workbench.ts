import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { UiPageWorkspaces, UiPageReviews, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { CodingHost } from "./main/host.js";
import { mountCodingDirectory } from "./main/directory-mount.js";
import { mountCodingSubtask } from "./subtask-conversation.js";
import { mountCoding } from "./main/mount.js";
import { mountCodingSettings } from "./settings/mcp.js";

/**
 * What the workbench hands Coding's bundle when it mounts a root: the shell's ports and the Host's review actions (`reviews`).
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
  readonly invokeAction: CodingHost["invokeAction"];
  readonly reviews: UiPageReviews<Element>;
  readonly view: CodingHost["view"];
  readonly drafts: CodingHost["drafts"];
  readonly returns: CodingHost["returns"];
}

/**
 * Mounts Coding's isolated `srcdoc` page (`src/browser/main`); its files face is Coding's own (`main/files-face.ts`), and partner
 * plugins such as Git render strictly in their own isolated frames (`C-10`). Built with esbuild into `dist/workbench-bundle.js`.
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
  const { mountPluginClient, readRefusal, pluginId, pluginRoute, confirm } = host;
  // What every client mounted here gets besides its own ports.
  const lent = { mountPluginClient, readRefusal, pluginId, pluginRoute, confirm, showToast: host.showToast };
  const showReviews = (element: Element, refs: readonly { readonly run_id: string }[], sessionId?: string | null, workspaceId?: string | null,
    query?: { runSession?: string; limit?: number }, control?: { signal?: AbortSignal }) => host.reviews.show(element,
    { runIds: refs.map(ref => ref.run_id), sessionId, workspaceId, ...query }, { signal: control?.signal });
  mountCoding({ ...lent, onRefresh: host.onRefresh, view: host.view, interaction: host.interaction, receipts: host.receipts, drafts: host.drafts, returns: host.returns,
    revealTask: () => { if (matchMedia("(max-width: 600px)").matches) host.hideDirectory?.(); },
    showReviews,
    addWorkspace: (workspacePath: string) => host.workspaces.add(workspacePath),
    readInstructions: () => host.workspaces.readInstructions(),
    offerCommitDraft: () => Promise.reject(new Error(globalThis.t.text("coding.commit.git-unavailable"))),
    selectWorkspace: async () => undefined, invokeAction: host.invokeAction,
    openItem: (plugin: string, id: string, title?: string) => host.openItem?.(plugin, id, title),
    openBeside: (plugin: string, id: string, title?: string) => host.openBeside?.(plugin, id, title),
    surfaceFor: host.surfaceFor,
  });
}
