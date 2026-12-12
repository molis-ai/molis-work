import type { ToolbarActionEvent, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { sanitizeSvgDataUri, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { DirectoryViewToolbarAction } from "@molis-ai/molis-work-ui-host";
import type { FrameDown, FrameHost, FramePack, FrameScope } from "./types.js";

const SPRITE_ICON_PATTERN = /^[a-z0-9-]+$/u;

export interface PageToolbarActionsOptions {
  readonly root: HTMLElement;
  readonly port: MessagePort;
  readonly scope: FrameScope;
  readonly pack: Pick<FramePack, "toolbarActions">;
  readonly pageId: string;
  readonly route: (path: string) => string;
  readonly ready: () => boolean;
  readonly showToast?: FrameHost["showToast"];
}

function renderToolbarButtonIcon(action: DirectoryViewToolbarAction): Element | null {
  if (action.icon_svg_data_uri) {
    const clean = sanitizeSvgDataUri(action.icon_svg_data_uri);
    if (clean) {
      const img = document.createElement("img");
      img.className = "mw-plugin-svg-icon";
      img.src = clean;
      img.alt = "";
      img.setAttribute("aria-hidden", "true");
      img.draggable = false;
      return img;
    }
  }
  if (action.icon && SPRITE_ICON_PATTERN.test(action.icon)) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", `#icon-${action.icon}`);
    svg.append(use);
    return svg;
  }
  return null;
}

/**
 * Host-side plugin view header toolbar for Manifest `ui.views[].toolbar_actions` (S11).
 * Renders buttons in trusted workbench chrome above the sandboxed plugin frame and dispatches clicks through
 * the standard `plugin-frame` bridge (`action_id` via `/api/host/plugin-page-actions` and/or `event` via `MessagePort`).
 */
export function pageToolbarActions(options: PageToolbarActionsOptions): { enable(): void } {
  const actions = options.pack.toolbarActions;
  if (!Array.isArray(actions) || actions.length === 0) {
    return { enable() {} };
  }

  const { root, port, scope, pageId, route, ready, showToast } = options;
  const header = document.createElement("header");
  header.className = "mw-plugin-view-toolbar";
  header.dataset.pluginViewToolbar = "";
  header.setAttribute("role", "toolbar");
  header.setAttribute("aria-label", root.dataset.workSurfaceLabel || uiText.text("workbench.immersive-shell.plugin"));

  const buttons: HTMLButtonElement[] = [];
  for (const action of actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mw-btn mw-btn--ghost mw-btn--sm mw-plugin-view-toolbar__btn";
    button.dataset.slot = "button";
    button.dataset.toolbarActionId = action.id;
    if (action.event) button.dataset.toolbarActionEvent = action.event;
    if (action.action_id) button.dataset.toolbarActionCapability = action.action_id;
    button.disabled = !ready();

    const glyph = renderToolbarButtonIcon(action);
    if (glyph) button.append(glyph);
    const label = document.createElement("span");
    label.dataset.slot = "button-label";
    label.textContent = action.label_text;
    button.append(label);

    scope.listen(button, "click", () => {
      if (!scope.alive || !ready()) return;
      const notifyChild = () => {
        if (!scope.alive) return;
        const message: Extract<FrameDown, { type: "toolbar-action" }> = {
          type: "toolbar-action",
          id: action.id,
          ...(action.event ? { event: action.event } : {}),
          ...(action.action_id ? { action_id: action.action_id } : {}),
        };
        try { port.postMessage(message); } catch { /* Frame port already closed. */ }
      };

      if (action.event) notifyChild();

      if (action.action_id && pageId) {
        button.disabled = true;
        void molisWorkRequest(route("/api/host/plugin-page-actions"), {
          body: { reference: { capability_id: action.action_id }, input: {} },
          headers: { "x-molis-plugin-page": pageId },
          scope,
        }).then(() => {
          if (!action.event) notifyChild();
        }, error => {
          if (scope.alive) showToast?.(error instanceof Error ? error.message : String(error), true);
        }).finally(() => {
          if (scope.alive) button.disabled = false;
        });
      } else if (!action.event && action.action_id) {
        notifyChild();
      }
    });

    buttons.push(button);
    header.append(button);
  }

  root.dataset.hasPluginToolbar = "true";
  root.prepend(header);
  scope.own(() => {
    header.remove();
    delete root.dataset.hasPluginToolbar;
  });

  return {
    enable() {
      if (!scope.alive) return;
      for (const button of buttons) button.disabled = false;
    },
  };
}

/**
 * Child-frame receiver for Manifest `ui.views[].toolbar_actions` clicks bridged over `MessagePort` (S11).
 * Notifies both `host.onToolbarAction(handler)` subscribers and `window` `CustomEvent("molis:toolbar-action")`.
 */
export function childToolbarActions(scope: FrameScope): {
  readonly onToolbarAction: NonNullable<UiPluginClientHost["onToolbarAction"]>;
  receive(message: Extract<FrameDown, { type: "toolbar-action" }>): void;
} {
  const listeners = new Set<(event: ToolbarActionEvent, signal: AbortSignal) => void | Promise<void>>();
  scope.own(() => { listeners.clear(); });

  return {
    onToolbarAction(handler) {
      listeners.add(handler);
      return () => { listeners.delete(handler); };
    },
    receive(message) {
      if (!scope.alive) return;
      const detail: ToolbarActionEvent = {
        id: message.id,
        ...(message.event ? { event: message.event } : {}),
        ...(message.action_id ? { action_id: message.action_id } : {}),
      };
      window.dispatchEvent(new CustomEvent("molis:toolbar-action", { detail }));
      for (const listener of [...listeners]) {
        if (!scope.alive) break;
        void Promise.resolve(listener(detail, scope.signal)).catch(() => { /* Listener handles its own failure state. */ });
      }
    },
  };
}
