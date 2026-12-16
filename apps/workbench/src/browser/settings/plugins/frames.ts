import type { FrameHost, FramePack, FrameScope } from "../../plugin-frame/types.js";
import type { SettingsContainer } from "../elements.js";

interface Page {
  retain(client: { dispose(): void; beforeReplace(): Promise<boolean> }): void;
}
type Mount = FrameHost["mountPluginClient"];
declare global {
  var molisWorkDisposeSettingsFrames: (container: HTMLElement) => void;
  var molisWorkMountSettingsFrames: (root?: SettingsContainer, page?: Page | null) => void;
  var __molisSettingsLifecycle: Mount | undefined;
  var __molisStandaloneSettingsLinkListener: boolean | undefined;
}

export function install(surfaces: [string, FramePack][], lifecycle: () => Mount) {
  const packs = Object.fromEntries(surfaces);
  const mountedByContainer = new WeakMap<HTMLElement, { dispose(): void }>();
  const mountedByRoot = new WeakMap<HTMLElement, { alive(): boolean; dispose(): void }>();
  let frameScript: Promise<void> | null = null;
  const ensureFrameBridge = () => {
    if (typeof globalThis.molisPluginFrames?.mount === "function") return Promise.resolve();
    if (!frameScript) {
      frameScript = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "/assets/molis-work-plugin-frame.js";
        script.onload = () => resolve();
        script.onerror = () => {
          frameScript = null;
          reject(new Error(globalThis.t.text("common.child.view-code-not-fetched")));
        };
        document.head.append(script);
      });
    }
    return frameScript;
  };
  const showToast: NonNullable<FrameHost["showToast"]> = (text, opt) => {
    const toast = document.querySelector<HTMLElement>("[data-settings-toast], [data-toast]");
    if (!toast) return;
    const isError = opt === true || (opt && typeof opt === "object" && opt.tone === "error");
    toast.textContent = String(text ?? "");
    toast.classList.toggle("is-error", Boolean(isError));
    toast.classList.add("is-visible");
    setTimeout(() => toast.classList.remove("is-visible"), 3000);
  };
  const disposeFrames = (container: HTMLElement) => {
    const entry = mountedByContainer.get(container);
    if (entry) {
      mountedByContainer.delete(container);
      entry.dispose();
    }
  };
  globalThis.molisWorkDisposeSettingsFrames = disposeFrames;
  const mountSettingsFrames = (root: SettingsContainer = document, page?: Page | null) => {
    const scope = root || document;
    const targets = [
      ...(scope instanceof HTMLElement && scope.matches('[data-plugin-slot="workbench.settings"]') ? [scope] : []),
      ...scope.querySelectorAll<HTMLElement>('[data-plugin-slot="workbench.settings"]'),
    ];
    if (!targets.length) return;
    const container =
      scope instanceof HTMLElement
        ? scope
        : document.querySelector<HTMLElement>("body.settings-page .settings-content") || document.body;
    const pending = targets.filter((frameRoot) => {
      const live = mountedByRoot.get(frameRoot);
      return !(
        live &&
        live.alive() &&
        frameRoot.isConnected &&
        (frameRoot.dataset.uiClientState === "loading" ||
          frameRoot.querySelector(":scope > iframe[data-plugin-frame]")?.isConnected)
      );
    });
    const existing = mountedByContainer.get(container);
    if (!pending.length && existing) {
      if (page?.retain) page.retain({ dispose: existing.dispose, beforeReplace: async () => true });
      return;
    }
    disposeFrames(container);
    let disposed = false;
    const scopes: FrameScope[] = [];
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      while (scopes.length) scopes.pop()!.dispose();
    };
    mountedByContainer.set(container, { dispose });
    if (page?.retain) page.retain({ dispose, beforeReplace: async () => true });
    const baseMountPluginClient = (globalThis.__molisSettingsLifecycle ||= lifecycle());
    void ensureFrameBridge().then(
      () => {
        if (disposed) return;
        for (const frameRoot of targets) {
          if (!frameRoot.isConnected) continue;
          const prev = mountedByRoot.get(frameRoot);
          if (prev) {
            mountedByRoot.delete(frameRoot);
            prev.dispose();
          }
          frameRoot.querySelectorAll(":scope > iframe[data-plugin-frame]").forEach((node) => node.remove());
          frameRoot.removeAttribute("data-ui-client-state");
          const source = frameRoot.dataset.pluginPageSource;
          const id = frameRoot.dataset.pluginClient || frameRoot.dataset.settingsSurface || "";
          const base = source
            ? {
                id: frameRoot.dataset.settingsSurface || id,
                plugin_id: frameRoot.dataset.installedPlugin || frameRoot.dataset.pluginOwner || "",
                bundle: id,
                assets: [],
                projection: source,
              }
            : packs[id] || { id, plugin_id: frameRoot.dataset.pluginOwner || "", bundle: id, assets: [] };
          const pack = frameRoot.dataset.pluginStatic === "true" ? { ...base, static: true } : base;
          const prefix = frameRoot.dataset.settingsRoutePrefix || "";
          let rootScope: FrameScope | null = null;
          const frameHost: FrameHost = {
            mountPluginClient: (el) => {
              const s = baseMountPluginClient(el);
              if (s && el === frameRoot) {
                rootScope = s;
                scopes.push(s);
                mountedByRoot.set(frameRoot, { alive: () => s.alive, dispose: () => s.dispose() });
                s.own(() => {
                  if (mountedByRoot.get(frameRoot)?.dispose) mountedByRoot.delete(frameRoot);
                });
                if (frameRoot.closest("[data-work-surface]")) {
                  s.whenVisible(() => () => {
                    if (!disposed) disposeFrames(container);
                  });
                }
              }
              return s;
            },
            route: (path) => prefix + path,
            projectId: () =>
              prefix.startsWith("/projects/")
                ? decodeURIComponent(prefix.slice("/projects/".length))
                : document.body.dataset.projectId || "",
            projectTitle: () => "",
            showToast,
          };
          void globalThis.molisPluginFrames.mount(frameRoot, frameHost, pack).then(
            (mounted) => {
              if (disposed) mounted.scope.dispose();
              else if (mounted.scope !== rootScope) scopes.push(mounted.scope);
            },
            (error) => {
              if (!disposed && frameRoot.isConnected) showToast(error?.message || String(error), true);
            },
          );
        }
      },
      (error) => {
        if (!disposed) showToast(error?.message || String(error), true);
      },
    );
  };
  globalThis.molisWorkMountSettingsFrames = mountSettingsFrames;
  if (!globalThis.__molisStandaloneSettingsLinkListener) {
    globalThis.__molisStandaloneSettingsLinkListener = true;
    document.addEventListener("molis-work:open-settings-path", (event) => {
      if (
        event.defaultPrevented ||
        !document.body.classList.contains("settings-page") ||
        document.querySelector("[data-tab-workspace]")
      )
        return;
      const href = (event as CustomEvent<{ href: string }>).detail?.href;
      if (typeof href !== "string") return;
      let url;
      try {
        url = new URL(href, location.origin);
      } catch {
        return;
      }
      if (url.origin === location.origin && url.pathname.startsWith("/settings")) {
        event.preventDefault();
        location.assign(url.pathname + url.search + url.hash);
      }
    });
  }
  if (document.body.classList.contains("settings-page")) mountSettingsFrames(document);
}
