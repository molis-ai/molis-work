import { ARTIFACT_ORIGINAL_INLINE_MAX_BYTES } from "@molis-ai/molis-work-contracts/modules/artifacts";
import {
  dispatchFileHandler,
  matchFileHandlers as matchFileHandlersRaw,
  type FileHandlerMode,
  type FileHandlerTarget,
  type MatchedFileHandler,
} from "../../file-handlers.js";
import { toastFailure } from "../browser-utils.js";
import { mountAttention } from "./attention.js";
import type { Shell } from "./initialization.js";
import type { Tab, TabOps, Workspace, WorkspaceState } from "./ports.js";
import { placeLayoutMenu } from "./tab-workspace-menus.js";

/** System-owned views share the tab layout without pretending to be installed plugins: the owner named by a
 * `[data-system-view-owner]` element draws into the root when `molis-work:system-view-changed` says it is open. */
export const createSystemTabs = ({
  getState,
  ops,
  apply,
  persist,
  close,
}: {
  getState(): WorkspaceState;
  ops: TabOps;
  apply(): void;
  persist(): void;
  close(pane: string, id: string): void;
}) => {
  const roots = new Map<string, HTMLElement>();
  const registered = (owner: string) =>
    typeof owner === "string" &&
    document.querySelector<HTMLElement>('[data-system-view-owner="' + CSS.escape(owner) + '"]');
  const root = (tab: Tab) => {
    if (!registered(tab.owner!)) return null;
    let node = roots.get(tab.id);
    if (!node) {
      node = document.createElement("section");
      node.className = "system-work-surface";
      node.dataset.systemTab = tab.id;
      node.dataset.systemOwner = tab.owner;
      node.dataset.systemItem = tab.itemId;
      roots.set(tab.id, node);
    }
    return node;
  };
  const sync = () => {
    const state = getState(),
      active = state.exclusive ? null : ops.activeTab(state);
    if (active?.kind === "system") document.title = active.title + " · Molis Work";
    const tabs = state.panes.flatMap((pane) => pane.tabs).filter((tab) => tab.kind === "system");
    document.dispatchEvent(
      new CustomEvent("molis-work:system-view-changed", {
        detail: {
          active: active?.kind === "system" ? { owner: active.owner, id: active.itemId, tab_id: active.id } : null,
          open: tabs.map((tab) => ({ owner: tab.owner, id: tab.itemId, tab_id: tab.id })),
        },
      }),
    );
    for (const [id, node] of roots)
      if (!tabs.some((tab) => tab.id === id)) {
        node.remove();
        roots.delete(id);
      }
  };
  document.addEventListener("molis-work:system-view-open", (event) => {
    const { owner, id, title, beside } = (event as CustomEvent).detail || {};
    if (!registered(owner) || typeof id !== "string" || !id) return;
    const state = getState();
    state.exclusive = null;
    let pane = state.panes.find((pane) =>
      pane.tabs.some((tab) => tab.kind === "system" && tab.owner === owner && tab.itemId === id),
    );
    if (pane) {
      const tab = pane.tabs.find((tab) => tab.owner === owner && tab.itemId === id)!;
      if (title) tab.title = title;
      ops.activate(state, pane.id, tab.id);
    } else {
      pane = ops.focused(state);
      const tab = {
        id: "system:" + crypto.randomUUID(),
        kind: "system" as const,
        owner,
        plugin: "",
        itemId: id,
        title: title || id,
      };
      pane.tabs.push(tab);
      const was = pane.activeTabId;
      pane.activeTabId = tab.id;
      if (beside) {
        ops.splitPane(state, pane.id, "right", "move", pane.id, tab.id);
        pane.activeTabId = was;
      }
    }
    apply();
    persist();
    event.preventDefault();
  });
  document.addEventListener("molis-work:system-view-close", (event) => {
    const { owner, id } = (event as CustomEvent).detail || {},
      state = getState();
    if (!registered(owner)) return;
    const pane = state.panes.find((pane) =>
      pane.tabs.some((tab) => tab.kind === "system" && tab.owner === owner && tab.itemId === id),
    )!;
    const tab = pane?.tabs.find((tab) => tab.owner === owner && tab.itemId === id);
    if (tab) close(pane.id, tab.id);
  });
  return { root, sync };
};

export const createScrollMemory = () => {
  const scrollMemory = new WeakMap<HTMLElement, [Element, number, number][]>();
  const scrolled = new Set<Element>();
  document.addEventListener(
    "scroll",
    (event) => {
      if ((event.target as HTMLElement)?.nodeType === 1) scrolled.add(event.target as Element);
    },
    { capture: true, passive: true },
  );
  const rememberScroll = (node: HTMLElement) => {
    const offsets: [Element, number, number][] = [];
    for (const element of scrolled) {
      if (!element.isConnected) scrolled.delete(element);
      else if (node.contains(element) && (element.scrollTop > 0 || element.scrollLeft > 0))
        offsets.push([element, element.scrollTop, element.scrollLeft]);
    }
    if (offsets.length) scrollMemory.set(node, offsets);
    else scrollMemory.delete(node);
  };
  const restoreScroll = (node: HTMLElement) => {
    const offsets = scrollMemory.get(node);
    if (!offsets) return;
    scrollMemory.delete(node);
    requestAnimationFrame(() =>
      offsets.forEach(([element, top, left]) => {
        if (!node.contains(element)) return;
        element.scrollTop = top;
        element.scrollLeft = left;
      }),
    );
  };
  return { rememberScroll, restoreScroll };
};

type DropChoice = { match: MatchedFileHandler; mode: "preview" | "import" | "export" };

const handlerModeOf = (entry: MatchedFileHandler): DropChoice["mode"] =>
  entry.handler.preview_view ? "preview" : entry.handler.import_action ? "import" : "export";

function handlerChoiceLabel(readText: Workspace["readText"], entry: MatchedFileHandler, mode: DropChoice["mode"]) {
  const plugin = entry.plugin_name || entry.surface_id;
  if (mode === "import") return readText("workbench.file-handlers.import-with-plugin", { plugin });
  if (mode === "export") return readText("workbench.file-handlers.export-with-plugin", { plugin });
  return readText("workbench.file-handlers.open-in-plugin", { plugin });
}

function encodeBase64Bytes(bytes: Uint8Array) {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

function pickFileHandlerMenu(
  readText: Workspace["readText"],
  droppedFile: File,
  choices: readonly DropChoice[],
  point?: { clientX: number; clientY: number },
) {
  return new Promise<DropChoice | null>((resolve) => {
    const fileName = droppedFile.name || readText("workbench.index.untitled");
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const menu = document.createElement("div");
    menu.className = "mw-menu";
    menu.setAttribute("popover", "auto");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", readText("workbench.file-handlers.choose-handler", { name: fileName }));
    menu.style.position = "fixed";
    menu.style.inset = "auto";
    menu.style.margin = "0";
    const heading = document.createElement("div");
    heading.className = "mw-menu__label";
    heading.setAttribute("aria-hidden", "true");
    heading.textContent = readText("workbench.file-handlers.choose-handler", { name: fileName });
    menu.append(heading);
    let settled = false;
    const finish = (choice: DropChoice | null) => {
      if (settled) return;
      settled = true;
      try {
        if (
          menu.isConnected &&
          typeof menu.hidePopover === "function" &&
          (!menu.matches || menu.matches(":popover-open"))
        )
          menu.hidePopover();
      } catch {
        /* Popover may already be closed. */
      }
      menu.remove();
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
      resolve(choice);
    };
    const items = choices.map((choice) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mw-menu__item";
      button.setAttribute("role", "menuitem");
      button.dataset.fileHandlerChoice = choice.match.surface_id;
      button.dataset.fileHandlerMode = choice.mode;
      button.textContent = handlerChoiceLabel(readText, choice.match, choice.mode);
      button.addEventListener("click", () => finish(choice));
      menu.append(button);
      return button;
    });
    menu.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(null);
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      const at = items.indexOf(document.activeElement as HTMLButtonElement);
      items[(at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
    });
    menu.addEventListener("toggle", (event) => {
      if ((event as ToggleEvent).newState === "closed") finish(null);
    });
    document.body.append(menu);
    if (typeof menu.showPopover === "function") menu.showPopover();
    const x = point && Number.isFinite(point.clientX) && point.clientX > 0 ? point.clientX : Math.floor(innerWidth / 2);
    const y =
      point && Number.isFinite(point.clientY) && point.clientY > 0 ? point.clientY : Math.floor(innerHeight / 2);
    const placed = placeLayoutMenu(
      { top: y, bottom: y, right: x + (menu.offsetWidth || 220) },
      { width: menu.offsetWidth || 220, height: menu.offsetHeight || 120 },
      { width: innerWidth, height: innerHeight },
    );
    if (placed.maxHeight != null) menu.style.maxHeight = placed.maxHeight + "px";
    menu.style.top = placed.top + "px";
    menu.style.left = placed.left + "px";
    items[0]?.focus({ preventScroll: true });
  });
}

export function createFileHandlers(
  workspace: Pick<Workspace, "directory" | "ops" | "plugins" | "host" | "readText" | "showToast">,
) {
  const { ops, plugins, host, readText, showToast } = workspace;
  const matchFileHandlers = (file: FileHandlerTarget, mode: FileHandlerMode = "any") =>
    matchFileHandlersRaw(workspace.directory, file || {}, mode).map((entry) => ({
      ...entry,
      plugin_name: entry.plugin_name || ops.pluginTitle(entry.surface_id),
    }));
  const openFileWithHandler = async (
    file: FileHandlerTarget,
    options: { mode?: FileHandlerMode; surfaceId?: string } = {},
  ) => {
    const mode = options.mode || "any";
    const candidates = matchFileHandlers(file, mode);
    const chosen = options.surfaceId ? candidates.find((item) => item.surface_id === options.surfaceId) : candidates[0];
    if (!chosen) return null;
    const ports = {
      openView: (surfaceId: string, viewId: string, openedFile: FileHandlerTarget) => {
        plugins.openPlugin(surfaceId, viewId, undefined, openedFile);
      },
      invokeAction: async (_pluginUuid: string, capabilityId: string, input: unknown) => {
        let surfaceEl = document.querySelector<HTMLElement>(
          '[data-work-surface="' + CSS.escape(chosen.surface_id) + '"]',
        );
        if (!surfaceEl?.dataset.pluginPage) {
          plugins.openPlugin(chosen.surface_id);
          surfaceEl = document.querySelector<HTMLElement>(
            '[data-work-surface="' + CSS.escape(chosen.surface_id) + '"]',
          );
          if (surfaceEl) await host.prepareSurface?.(surfaceEl, "open");
          surfaceEl = document.querySelector<HTMLElement>(
            '[data-work-surface="' + CSS.escape(chosen.surface_id) + '"]',
          );
        }
        const pageId = surfaceEl?.dataset.pluginPage;
        if (!pageId) return undefined;
        return molisWorkRequest(host.route("/api/host/plugin-page-actions"), {
          body: { reference: { capability_id: capabilityId }, input },
          headers: { "x-molis-plugin-page": pageId },
        });
      },
    };
    return dispatchFileHandler(chosen, file || {}, ports, mode === "any" ? undefined : mode);
  };
  const dedupeDropChoices = (matches: readonly MatchedFileHandler[]): DropChoice[] => {
    const seen = new Set<string>();
    const choices: DropChoice[] = [];
    for (const match of matches) {
      const mode = handlerModeOf(match);
      const key = match.surface_id + "\u0000" + mode;
      if (seen.has(key)) continue;
      seen.add(key);
      choices.push({ match, mode });
    }
    return choices;
  };
  const handleDroppedFiles = async (files: Iterable<File>, point?: { clientX: number; clientY: number }) => {
    const unopened: File[] = [];
    for (const droppedFile of files) {
      const fileName = droppedFile?.name || readText("workbench.index.untitled");
      const target: FileHandlerTarget & { content_base64?: string } = {
        ...(droppedFile?.name ? { name: droppedFile.name } : {}),
        ...(droppedFile?.type ? { mime_type: droppedFile.type } : {}),
        ...(typeof droppedFile?.size === "number" ? { size_bytes: droppedFile.size } : {}),
      };
      const choices = dedupeDropChoices(matchFileHandlers(target, "any"));
      if (!choices.length) {
        unopened.push(droppedFile);
        continue;
      }
      const picked =
        choices.length === 1 ? choices[0]! : await pickFileHandlerMenu(readText, droppedFile, choices, point);
      if (!picked) continue;
      const mode: FileHandlerMode = choices.length === 1 ? "any" : picked.mode;
      // R8: L5 inline memory guard — reject oversized files before arrayBuffer() + Base64 encoding (matches ARTIFACT_ORIGINAL_INLINE_MAX_BYTES).
      if (
        picked.mode !== "preview" &&
        !picked.match.handler.preview_view &&
        typeof droppedFile?.arrayBuffer === "function"
      ) {
        const limitMb = ARTIFACT_ORIGINAL_INLINE_MAX_BYTES / 1_000_000;
        if (typeof droppedFile.size === "number" && droppedFile.size > ARTIFACT_ORIGINAL_INLINE_MAX_BYTES) {
          showToast(readText("workbench.file-handlers.drop-too-large", { name: fileName, limit: limitMb }), true);
          continue;
        }
        try {
          const buffer = await droppedFile.arrayBuffer();
          if (buffer.byteLength > ARTIFACT_ORIGINAL_INLINE_MAX_BYTES) {
            showToast(readText("workbench.file-handlers.drop-too-large", { name: fileName, limit: limitMb }), true);
            continue;
          }
          target.content_base64 = encodeBase64Bytes(new Uint8Array(buffer));
        } catch {
          /* Proceed with file metadata if bytes cannot be read inline. */
        }
      }
      document.dispatchEvent(
        new CustomEvent("molis-work:open-file", { detail: { file: target, mode, surfaceId: picked.match.surface_id } }),
      );
    }
    // Nothing opens these: something new can be made of them (`intake`).
    if (unopened.length)
      document.dispatchEvent(
        new CustomEvent("molis:files", {
          detail: { files: unopened, x: point?.clientX ?? innerWidth / 2, y: point?.clientY ?? innerHeight / 2 },
        }),
      );
  };
  globalThis.molisFileHandlers = { match: matchFileHandlers, open: openFileWithHandler };
  document.addEventListener("molis-work:open-file", (event) => {
    const detail = (event as CustomEvent).detail;
    if (!detail?.file) return;
    void openFileWithHandler(detail.file, { mode: detail.mode, surfaceId: detail.surfaceId }).then(
      (outcome) => detail.onResult?.(outcome),
      (error) => {
        toastFailure(error);
        detail.onError?.(error);
      },
    );
  });
  return { matchFileHandlers, openFileWithHandler, handleDroppedFiles };
}

type WorkItemLayoutWorkspace = Pick<
  Workspace,
  | "applying"
  | "state"
  | "sidePane"
  | "panes"
  | "ops"
  | "strip"
  | "plugins"
  | "host"
  | "currentWorkItemId"
  | "openingSource"
  | "readItemLayouts"
  | "storageKey"
  | "tabHistory"
  | "HISTORY_LIMIT"
  | "openRecords"
  | "rememberScroll"
>;

function handleRecordSelected(workspace: WorkItemLayoutWorkspace, detail: Record<string, string | undefined>) {
  const { plugin, itemId, title, paneTab, paneId } = detail;
  if (workspace.applying || !plugin || !itemId) return;
  const side = workspace.state.side.blocks.find((block) => block.kind === "pane" && block.id === paneTab);
  if (side) {
    if (side.plugin === plugin && side.item && (side.item !== itemId || (title && side.title !== title))) {
      const existing = side.item !== itemId
        ? workspace.state.side.blocks.find((block) => block !== side && block.kind === "pane" && block.plugin === plugin && block.item === itemId)
        : undefined;
      if (existing) {
        if (title) existing.title = title;
        workspace.ops.closeSide(workspace.state, side.id);
        workspace.ops.openSide(workspace.state, existing.itemId!);
      } else {
        side.item = itemId;
        if (title) side.title = title;
      }
      workspace.sidePane!.restore();
      workspace.panes.persist();
    }
    return;
  }
  const pane = paneId ? workspace.panes.paneById(paneId) : workspace.ops.focused(workspace.state);
  const tab = pane ? pane.tabs.find((item) => item.id === pane.activeTabId) : null;
  if (!pane || !tab || tab.plugin !== plugin || tab.kind !== "item" || (paneTab && paneTab !== tab.id)) return;
  if (tab.itemId === itemId) {
    // A refresh may publish a new title for the same record. Only its own mounted tab can rename it.
    if (paneTab !== tab.id || !title || title === tab.title) return;
  } else {
    const existing = pane.tabs.find((item) => item.plugin === plugin && item.kind === "item" && item.itemId === itemId);
    if (existing) {
      if (tab.view === "work") existing.view = "work";
      workspace.strip.activate(pane.id, existing.id);
      return;
    }
    tab.itemId = itemId;
  }
  if (title) tab.title = title;
  workspace.panes.apply();
  workspace.panes.persist();
}

function renameWorkItemTabs(workspace: WorkItemLayoutWorkspace, itemId: string, itemName: string) {
  let renamed = false;
  for (const pane of workspace.state.panes) {
    for (const tab of pane.tabs) {
      if (tab.kind === "system" && tab.owner === "work-item" && tab.itemId === itemId && tab.title !== itemName) {
        tab.title = itemName;
        renamed = true;
      }
    }
  }
  if (renamed) {
    workspace.panes.apply();
    workspace.panes.persist();
  }
}

function restoreWorkItemLayout(
  workspace: WorkItemLayoutWorkspace,
  nextId: string | null,
  detail: { source?: unknown; item_name?: string },
  activeItemStorageKey: string,
  switchNumber: number,
  openSource: (source: unknown, itemId: string, generation: number) => void,
) {
  workspace.currentWorkItemId = nextId;
  try {
    if (nextId) localStorage.setItem(activeItemStorageKey, nextId);
    else localStorage.removeItem(activeItemStorageKey);
  } catch {
    /* ignore */
  }
  const savedEntry = nextId ? workspace.readItemLayouts()[nextId] : null;
  workspace.openingSource = Boolean(savedEntry?.openingSource);
  const savedState = nextId
    ? savedEntry?.state
    : (() => {
        try {
          return JSON.parse(localStorage.getItem(workspace.storageKey) || "null");
        } catch {
          return null;
        }
      })();
  workspace.tabHistory.clear();
  if (savedEntry?.history && typeof savedEntry.history === "object") {
    for (const [pid, h] of Object.entries(savedEntry.history as Record<string, { stack: string[]; index: number }>)) {
      if (Array.isArray(h?.stack))
        workspace.tabHistory.set(pid, {
          stack: h.stack.slice(-workspace.HISTORY_LIMIT),
          index: Math.max(-1, Math.min(Number(h.index) || 0, h.stack.length - 1)),
        });
    }
  }
  workspace.openRecords =
    savedEntry?.openRecords && typeof savedEntry.openRecords === "object" ? { ...savedEntry.openRecords } : {};
  const saved = workspace.panes.readSaved(savedState);
  if (saved) {
    workspace.state = workspace.ops.normalizeLayout(saved);
    workspace.panes.apply();
    workspace.sidePane?.restore();
    workspace.panes.persist();
    if (workspace.openingSource && detail.source) openSource(detail.source, nextId!, switchNumber);
    return;
  }
  workspace.state = workspace.ops.create();
  workspace.sidePane?.restore();
  workspace.panes.apply();
  if (nextId) {
    workspace.sidePane?.open("item-contents");
    if (detail.source) openSource(detail.source, nextId, switchNumber);
    else
      document.dispatchEvent(
        new CustomEvent("molis-work:system-view-open", {
          detail: { owner: "work-item", id: nextId, title: detail.item_name || nextId },
          cancelable: true,
        }),
      );
  } else workspace.sidePane?.restore();
  workspace.panes.persist();
}

/** Per-item PFG-22 workspace state layer (specs/work-mainline §4.3, MLN-05, MLN-06) + record-selected tab binding. */
export function bindWorkItemLayouts(workspace: WorkItemLayoutWorkspace, activeItemStorageKey: string) {
  let sourceReadPending = false,
    itemSwitch = 0;

  // Choosing another record inside an item tab (a directory or relation link) takes the tab with it, so its
  // label and restore target match what it shows; a record that already has its own tab is opened there instead.
  document.addEventListener("molis-work:record-selected", (event) =>
    handleRecordSelected(workspace, (event as CustomEvent).detail ?? {}),
  );

  const openSource = (source: unknown, itemId: string, generation: number) => {
    workspace.openingSource = true;
    sourceReadPending = true;
    workspace.panes.persist();
    void molisWorkRequest<{ target?: { kind: string; surface: string; id?: string; title: string } }>(
      workspace.host.route("/api/mainline/open"),
      { body: { subject: source } },
    )
      .then((found) => {
        if (workspace.currentWorkItemId !== itemId || generation !== itemSwitch) return;
        workspace.openingSource = false;
        if (!found?.target) {
          workspace.panes.persist();
          return;
        }
        const to = found.target;
        if (to.kind === "surface" || !to.id) workspace.plugins.openPlugin(to.surface);
        else workspace.plugins.openItem(to.surface, to.id, to.title);
        workspace.panes.persist();
      })
      .catch((error) => {
        if (workspace.currentWorkItemId !== itemId || generation !== itemSwitch) return;
        workspace.openingSource = false;
        workspace.panes.persist();
        if ((error as { name?: string } | null)?.name === "AbortError") return;
        toastFailure(error, undefined, {
          retry: () => {
            if (workspace.currentWorkItemId === itemId && generation === itemSwitch)
              openSource(source, itemId, generation);
          },
        });
      })
      .finally(() => {
        if (generation === itemSwitch) sourceReadPending = false;
      });
  };

  document.addEventListener("molis-work:work-item-changed", (event) => {
    const detail = (event as CustomEvent).detail || {};
    const nextId = typeof detail.item_id === "string" && detail.item_id ? detail.item_id : null;
    if (nextId === workspace.currentWorkItemId) {
      if (workspace.openingSource && detail.source && !sourceReadPending)
        openSource(detail.source, nextId!, itemSwitch);
      if (nextId && detail.item_name) renameWorkItemTabs(workspace, nextId, detail.item_name);
      return;
    }
    for (const node of workspace.panes.collectMounted()) if (!node.hidden) workspace.rememberScroll(node);
    workspace.panes.persist();
    sourceReadPending = false;
    restoreWorkItemLayout(workspace, nextId, detail, activeItemStorageKey, ++itemSwitch, openSource);
  });
}

export interface ShellRestoreRefs {
  globalSearchPalette: { handleKeyboard(event: KeyboardEvent): void } | null;
  immersiveNavigation: { sync(): void } | null;
  settingsDirectory: {
    loadProjectSection?(section: string, fetchPath?: string): Promise<void> | undefined;
    getProjectActive?(): string | undefined;
    loadSection?(section: string, fetchPath?: string): Promise<void> | undefined;
    getActive?(): string | undefined;
  } | null;
}

function bindShellWindowEvents(page: Shell, refs: ShellRestoreRefs) {
  const { workspace, treePane, navigation, editing, documents } = page;
  let desktopCompanionActive =
    document.body.dataset.desktopShell === "true" && matchMedia("(max-width: 760px)").matches;
  addEventListener("popstate", () => {
    if (page.localPathname() === "/") {
      navigation.setDesktopDirectory("root", false, false);
      if (!navigation.openWorkbenchSurface("home")) navigation.setDesktopWorkSurface("home");
    }
  });
  addEventListener("pagehide", documents.saveUiState);
  addEventListener("keydown", (event) => {
    if (event.defaultPrevented) return;
    refs.globalSearchPalette?.handleKeyboard(event);
  });
  addEventListener("resize", () => {
    const nextCompanionActive =
      document.body.dataset.desktopShell === "true" && matchMedia("(max-width: 760px)").matches;
    if (nextCompanionActive && !desktopCompanionActive && workspace.dataset.workspaceMode === "graph")
      editing.setMobileView("document");
    desktopCompanionActive = nextCompanionActive;
    editing.applyMobilePanePresence();
    documents.setTreeWidth(
      parseFloat(workspace.style.getPropertyValue("--tree-width")) || treePane.getBoundingClientRect().width,
      false,
    );
  });
}

function readStoredShellUi(page: Shell, uiStorageKey: string) {
  let restoredUi = false,
    restoredMobileView = "",
    resetTabLayout = false;
  for (const key of [uiStorageKey, ...["current", "archive", "trash"].map((view) => uiStorageKey + ":" + view)]) {
    try {
      const ui = JSON.parse(sessionStorage.getItem(key) || "null");
      if (
        ui &&
        (Object.hasOwn(ui, "feedTask") ||
          Object.values(ui.feedPresets || {}).some((preset) => preset && Object.hasOwn(preset, "task")))
      ) {
        sessionStorage.removeItem(key);
        resetTabLayout = true;
      }
    } catch {
      /* Unreadable caches are ignored by the existing restore below. */
    }
  }
  try {
    const stored = JSON.parse(
      sessionStorage.getItem(page.storageKey) ||
        (page.uiScope === "current" ? sessionStorage.getItem(uiStorageKey) : null) ||
        "null",
    );
    if (stored) {
      page.documents.applyUiState(stored);
      restoredUi = true;
      restoredMobileView = stored.mobileView === "document" || stored.mobileView === "tree" ? stored.mobileView : "";
      sessionStorage.setItem(page.storageKey, JSON.stringify(stored));
    }
  } catch {
    /* Fall back to default view when persisted UI state is unreadable. */
  }
  if (!restoredUi) page.documents.openDefaultView();
  return { restoredUi, restoredMobileView, resetTabLayout };
}

function handleShellQueryParams(page: Shell) {
  const { desktopWorkSurfaces, navigation, editing } = page;
  // An address the project does not have opens here (the server sends it with ?missing=): say so, then forget it.
  // An installed plugin opens only if this workbench actually rendered its stage.
  const askedSurface = new URLSearchParams(location.search).get("openSurface");
  if (
    askedSurface &&
    desktopWorkSurfaces.some(
      (stage) =>
        stage.dataset.workSurface === askedSurface &&
        (stage.dataset.installedPlugin || stage.querySelector<HTMLFormElement>("form[data-package-repair]")),
    )
  ) {
    const cleaned = new URL(location.href);
    cleaned.searchParams.delete("openSurface");
    history.replaceState(history.state, "", cleaned);
    setTimeout(() => {
      const entry = [...document.querySelectorAll<HTMLElement>("[data-work-surface-open]")].find(
        (el) => el.dataset.workSurfaceOpen === navigation.canonicalSurface(askedSurface),
      );
      if (entry) navigation.openSurfaceEntry(askedSurface, entry);
    }, 0);
  }
  const missingPage = new URLSearchParams(location.search).get("missing");
  if (missingPage) {
    editing.showToast(
      globalThis.t.text("workbench.initialization.page-does-not-exist-path", { path: missingPage }),
      true,
    );
    const cleaned = new URL(location.href);
    cleaned.searchParams.delete("missing");
    history.replaceState(history.state, "", cleaned);
  }
}

export function restoreShellSession(page: Shell, refs: ShellRestoreRefs, uiStorageKey: string) {
  const { treePane, route, readText, project, navigation, editing, documents, tabWorkspace: tw } = page;
  const sd = refs.settingsDirectory;
  bindShellWindowEvents(page, refs);
  documents.setTreeWidth(treePane.getBoundingClientRect().width, false);
  const { restoredUi, restoredMobileView, resetTabLayout } = readStoredShellUi(page, uiStorageKey);
  refs.immersiveNavigation?.sync();
  const navigationType = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming)?.type;
  const restoredNavigation = restoredUi && ["reload", "back_forward"].includes(navigationType);
  const pageOwner = document.body.dataset.pageOwner || "";
  const pageAddressItem = document.body.dataset.pageAddressItem || "";
  const addressItem =
    pageOwner && pageAddressItem
      ? {
          plugin: pageOwner,
          itemId: pageAddressItem,
          title: document.body.dataset.pageAddressTitle || undefined,
          view: document.body.dataset.pageAddressView || undefined,
        }
      : null;
  const pageOwnsAddress = document.body.dataset.pageOwnsAddress === "true";
  tw?.restore(addressItem && !restoredNavigation ? addressItem : null, resetTabLayout);
  const restoredExclusive = tw?.state?.()?.exclusive;
  const settingsKind =
    restoredExclusive === "settings" || restoredExclusive === "project-settings"
      ? restoredExclusive
      : treePane?.dataset.desktopDirectory === "settings" || treePane?.dataset.desktopDirectory === "project-settings"
        ? treePane.dataset.desktopDirectory
        : "";
  if (settingsKind) {
    // A reload stays on the category (and the page inside it) the person was on: "<section>" or "<section> <address>".
    const [section, ...address] = (tw?.coverPlace?.(settingsKind) || "").split(" ");
    const fetchPath = address.join(" ") || undefined;
    navigation.setDesktopDirectory(settingsKind, false, false);
    tw?.setExclusive(settingsKind);
    if (settingsKind === "project-settings")
      void sd?.loadProjectSection?.(section || sd.getProjectActive?.() || "general", fetchPath);
    else void sd?.loadSection?.(section || sd.getActive?.() || "appearance", fetchPath);
  }
  if (!tw && !pageOwnsAddress && !restoredNavigation) {
    navigation.setDesktopDirectory("root", false, false);
    navigation.setDesktopWorkSurface("home", false, false);
    documents.saveUiState();
  }
  let initialHashTargetId = "";
  try {
    initialHashTargetId = decodeURIComponent(location.hash.slice(1));
  } catch {
    /* Ignore malformed URL hash fragment. */
  }
  if (!restoredUi && initialHashTargetId) void documents.revealDeepLinkFromId(initialHashTargetId);
  refs.immersiveNavigation?.sync();
  tw?.apply();
  if (addressItem && !restoredNavigation && tw) {
    tw.openItem(addressItem.plugin, addressItem.itemId, addressItem.title, addressItem.view);
  } else if (pageOwnsAddress && pageOwner && !restoredNavigation && tw) {
    tw.openPlugin(pageOwner);
  } else if (tw && !pageOwnsAddress && navigationType !== "reload" && navigationType !== "back_forward"
    && !new URLSearchParams(location.search).has("save-setup")) { // whoever comes to keep the arrangement finds it as it stood
    tw.landAtProjectRoot?.();
  }
  // The restored tab selects the plugin whose notices the shared attention read should include.
  mountAttention({
    translate: readText,
    route,
    projectId: project.project_id,
    openItem: (plugin, id, title) => tw?.openItem(plugin, id, title!),
  });
  if (
    !(Boolean(addressItem) && !restoredNavigation) &&
    matchMedia("(max-width: 760px)").matches &&
    (restoredMobileView === "tree" || restoredMobileView === "document")
  ) {
    editing.setMobileView(restoredMobileView);
  }
  handleShellQueryParams(page);
}
