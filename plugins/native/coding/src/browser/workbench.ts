import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { UiPageWorkspaces, UiPageReviews, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { CodingHost } from "./main/host.js";
import { mountSideBoard } from "./side-board.js";
import { mountCoding } from "./main/mount.js";
import { renderCodingSettings } from "./settings/document.js";
import { mountCodingSettings } from "./settings/mcp.js";

/**
 * What the workbench hands Coding's bundle when it mounts a root: the shell's ports and the Host's review actions (`reviews`).
 */
export interface CodingWorkbenchHost extends Pick<UiPluginClientHost, "onRefresh" | "invalidate" | "showToast" | "scope" | "route" | "projectId" | "mount" | "runs" | "boards" | "messages" | "side"> {
  readonly root: HTMLElement;
  readonly mountPluginClient: CodingHost["mountPluginClient"];
  /** What a page says when the router refused a read for who-may-read reasons; empty for any other failure. */
  readonly readRefusal?: CodingHost["readRefusal"];
  /** The Manifest identity this page runs under, and a path under it in the current project. */
  readonly pluginId: string;
  readonly pluginRoute: CodingHost["pluginRoute"];
  readonly confirm: UiPluginClientHost["confirm"];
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
 * plugins such as Git render strictly in their own isolated frames (`C-10`). Built with esbuild into `dist/client.mjs`.
 */
export function codingWorkbench(host: CodingWorkbenchHost): void {
  const { root } = host;
  if (!(root instanceof HTMLElement)) return;
  if (host.mount?.target_slot_id === "workbench.settings") {
    root.innerHTML = renderCodingSettings(host.view.initial);
    mountCodingSettings(host, root.querySelector<HTMLElement>("[data-coding-settings]")!);
    return;
  }
  if (host.side) { mountSideBoard(host); return; }
  const { mountPluginClient, readRefusal, pluginId, pluginRoute, confirm } = host;
  // What every client mounted here gets besides its own ports.
  const lent = { root, projectId: host.projectId, route: host.route, mountPluginClient, readRefusal, pluginId, pluginRoute, confirm, showToast: host.showToast };
  const showReviews = (element: Element, refs: readonly { readonly run_id: string }[], sessionId?: string | null, workspaceId?: string | null,
    query?: { runSession?: string; limit?: number }, control?: { signal?: AbortSignal }) => host.reviews.show(element,
    { runIds: refs.map(ref => ref.run_id), sessionId, workspaceId, ...query }, { signal: control?.signal });
  mountCoding({ ...lent, onRefresh: host.onRefresh, runs: host.runs, boards: host.boards, messages: host.messages, view: host.view, interaction: host.interaction, receipts: host.receipts, drafts: host.drafts, returns: host.returns,
    revealTask: () => { if (matchMedia("(max-width: 600px)").matches) host.hideDirectory?.(); },
    showReviews,
    addWorkspace: (workspacePath: string) => host.workspaces.add(workspacePath),
    readInstructions: () => host.workspaces.readInstructions(),
    selectWorkspace: async () => undefined, invokeAction: host.invokeAction,
    openItem: (plugin: string, id: string, title?: string) => host.openItem?.(plugin, id, title),
    openBeside: (plugin: string, id: string, title?: string) => host.openBeside?.(plugin, id, title),
    surfaceFor: host.surfaceFor,
  });
}
