import { toastFailure } from "../failure-toast.js";
import type { DeferredHost, PrepareIntent } from "./ports.js";
import type { FramePack, FrameScope } from "../plugin-frame/types.js";
import { PLATFORM_SURFACE_CLIENT_PATHS } from "@molis-ai/molis-work-ui-host/platform-client-paths";
import { readClientPluginDirectory, pluginFrameDeclarations } from "../../client-directory.js";
import { slowSurface } from "./slow-surface.js";

/**
 * Trusted Host surfaces retain their client and lifetime. Registered plugin code runs only inside its opaque frame;
 * the owner loads the shared frame bridge and never executes a plugin bundle.
 */
export const createDeferredClients = (host: DeferredHost, deferredPacks: FramePack[]) => {
  // Each failure says what went wrong (F-21); the toast carries it, and the button on the surface only offers to load it again.
  // R8, C-10: this build binds only executable bundles. The live directory supplies their declarations.
  const packs = deferredPacks;
  const readDirectory = readClientPluginDirectory;
  const frameDeclarations = pluginFrameDeclarations;
  const scripts = new Map<string, Promise<void>>(),
    mounting = new WeakMap<HTMLElement, Promise<boolean | FrameScope>>(),
    selections = new WeakMap<HTMLElement, { placeKey?: string; detail: unknown }>(),
    records = new WeakMap<HTMLElement, { placeKey?: string; ask: { signal?: AbortSignal; reply(shown: boolean): void } }>();
  // A record asked of a framed page that is not mounted yet (`open-record`) is handed to its frame once the frame listens; the
  // ask is answered `false` when the mount fails or the page is put away first.
  const releaseRecord = (root: HTMLElement, mounted: boolean) => {
    const pending = records.get(root);
    if (!pending) return;
    records.delete(root);
    const { ask, placeKey } = pending;
    if (
      !mounted ||
      placeKey !== root.dataset.paneTab ||
      ask.signal?.aborted ||
      document.dispatchEvent(new CustomEvent("molis-work:open-record", { cancelable: true, detail: ask }))
    )
      ask.reply(false);
  };
  const scope = host.scope as typeof host.scope & { timeout(run: () => void, ms: number): number; clearTimeout(timer: number): void };
  const platformScripts = PLATFORM_SURFACE_CLIENT_PATHS;
  const loadPlatformClient = (id: string) =>
    Object.hasOwn(platformScripts, id)
      ? load(platformScripts[id as keyof typeof platformScripts])
      : Promise.reject(new Error(globalThis.t.text("common.child.view-entry-missing")));
  const load = (url: string) => {
    if (scope.signal.aborted) return Promise.reject(scope.signal.reason);
    if (scripts.has(url)) return scripts.get(url)!;
    const waiting = new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = url;
      let settled = false;
      // No clock ends a load (decision 70): a slow one only shows the note (waiting); a request that fails still fails now.
      const finish = (error?: unknown) => {
        if (settled) return;
        settled = true;
        scope.signal.removeEventListener("abort", abort);
        script.onload = null;
        script.onerror = null;
        if (error) {
          script.remove();
          scripts.delete(url);
          reject(error);
        } else resolve();
      };
      const abort = () => finish(scope.signal.reason);
      scope.signal.addEventListener("abort", abort, { once: true });
      script.onload = () => finish();
      script.onerror = () => finish(new Error(globalThis.t.text("common.child.view-code-not-fetched")));
      document.head.append(script);
    });
    scripts.set(url, waiting);
    return waiting;
  };
  // A script still being fetched after 10 s says so on the surface. It offers no reload: a second request for the same
  // script would run it twice once the first arrives (an inserted script runs even after it is removed).
  const noted = <T>(root: HTMLElement, pending: Promise<T>) => {
    if (!root) return pending;
    let dismiss: (() => void) | undefined;
    const timer = scope.timeout(() => {
      if (root.isConnected && !root.closest<HTMLElement>("[hidden], [data-surface-pool]")) dismiss = slowSurface(root, globalThis.t.text);
    }, 10_000);
    const done = () => {
      scope.clearTimeout(timer);
      dismiss?.();
    };
    return pending.then(
      (value) => {
        done();
        return value;
      },
      (error) => {
        done();
        throw error;
      },
    );
  };
  const frameAssets = async (root: HTMLElement) => {
    await noted(root, load("/assets/molis-work-plugin-frame.js"));
    return globalThis.molisPluginFrames.assets;
  };
  const settle = (root: HTMLElement, state: string) => {
    root.inert = false;
    root.removeAttribute("aria-busy");
    root.dataset.uiClientState = state;
  };
  const loading = (root: HTMLElement) => {
    root.inert = true;
    root.setAttribute("aria-busy", "true");
    root.dataset.uiClientState = "loading";
  };
  const surfaceClient = (root: HTMLElement) => {
    const source = root.dataset.pluginPageSource;
    const id = root.dataset.pluginClient || root.dataset.workSurface!;
    const registered = packs.find((pack) => pack.id === id);
    // R8, C-10: declarative surfaces with a Host-bound producer use the platform's frame bridge.
    return source
      ? { id, plugin_id: root.dataset.installedPlugin!, bundle: id, assets: [], projection: source }
      : registered ||
          (root.dataset.pluginProducer && root.dataset.pluginOwner === id ? { id, plugin_id: id, bundle: id, assets: [] } : null);
  };
  const surfacePack = (root: HTMLElement, base: NonNullable<ReturnType<typeof surfaceClient>>) => {
    const dir = readDirectory(document).find((entry) => entry.id === base.plugin_id);
    const viewId = root.dataset.pluginView || dir?.opening_view;
    const toolbarActions =
      viewId && Array.isArray(dir?.view_toolbar_actions?.[viewId]) && dir.view_toolbar_actions[viewId].length
        ? dir.view_toolbar_actions[viewId]
        : undefined;
    return { ...base, ...frameDeclarations(dir), ...(toolbarActions ? { toolbarActions } : {}) };
  };
  // The same scope waits for a hidden place, opens the grant and owns the frame. A narrow
  // pane can stay hidden indefinitely, without downloading its bundle or reporting failure.
  const shown = (client: FrameScope) =>
    new Promise<void>((resolve, reject) => {
      client.assertCurrent();
      if (client.visible) {
        resolve();
        return;
      }
      const cancel = () => reject(client.signal.reason);
      client.signal.addEventListener("abort", cancel, { once: true });
      const stop = client.whenVisible(() => {
        stop();
        client.signal.removeEventListener("abort", cancel);
        resolve();
      });
    });
  const prepare = (root: HTMLElement | null | undefined, request: PrepareIntent = "open") => {
    const { intent, mountObject } = typeof request === "string" ? { intent: request } : request;
    if (!root?.isConnected || scope.signal.aborted || (intent === "restore" && root.dataset.uiClientState === "failed"))
      return Promise.resolve(false);
    if (mounting.has(root)) return mounting.get(root);
    if (!root.hasAttribute("data-deferred-surface")) return Promise.resolve(root.dataset.uiClientState === "ready");
    const base = surfaceClient(root);
    if (
      !base ||
      root.closest<HTMLElement>("[data-surface-pool]") ||
      (root.closest<HTMLElement>("[hidden]") && !(base.plugin_id && root.dataset.paneTab))
    )
      return Promise.resolve(false);
    // A real reopen replaces this surface's previous failure, just as its retry button does.
    for (const retry of root.querySelectorAll<HTMLButtonElement>(":scope > div > [data-ui-client-retry]")) retry.parentElement!.remove();
    const template = root.querySelector<HTMLTemplateElement>(":scope > template[data-deferred-content]");
    if (!base.plugin_id && template) {
      root.append(template.content);
      template.remove();
    }
    const pending = (async () => {
      let client;
      try {
        if (base.plugin_id) {
          client = host.mountPluginClient(root);
          if (!client) throw new Error("View is already mounted");
          client.own(() => {
            if (!root.isConnected) releaseRecord(root, false);
          });
          if (!client.visible) await shown(client);
          client.assertCurrent();
          loading(root);
          await frameAssets(root);
          client.assertCurrent();
          if (!client.visible) {
            settle(root, "idle");
            releaseRecord(root, false);
            await shown(client);
            client.assertCurrent();
            loading(root);
          }
          const frameHost = mountObject ? { ...host, mountObject } : host;
          const mounted = await globalThis.molisPluginFrames.mount(root, frameHost, surfacePack(root, base), { scope: client });
          client = mounted.scope;
          client.assertCurrent();
        } else {
          loading(root);
          for (const asset of base.assets) await noted(root, load(asset));
          await noted(root, loadPlatformClient(base.id));
          if (!root.isConnected || scope.signal.aborted) return false;
          const factory = globalThis.molisWorkbenchPluginFactories?.[base.bundle] as ((host: { root: HTMLElement }) => void) | undefined;
          if (!factory) throw new Error(globalThis.t.text("common.child.view-entry-missing"));
          const platform = { ...host, root };
          factory(platform);
        }
        root.removeAttribute("data-deferred-surface");
        settle(root, "ready");
        const selection = selections.get(root);
        if (selection) {
          selections.delete(root);
          if (selection.placeKey === root.dataset.paneTab)
            root.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: selection.detail }));
        }
        releaseRecord(root, true);
        return client || true;
      } catch (error) {
        client?.dispose();
        mounting.delete(root);
        releaseRecord(root, false);
        if (!root.isConnected || scope.signal.aborted) return false;
        settle(root, "failed");
        const notice = document.createElement("div");
        notice.style.cssText = "position:absolute;right:12px;top:12px;z-index:30";
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "mw-btn mw-btn--ghost";
        retry.textContent = globalThis.t.text("workbench.deferred-plugin-client.reload");
        retry.dataset.uiClientRetry = "true";
        retry.onclick = () => {
          notice.remove();
          void prepare(root, { intent: "open", mountObject });
        };
        notice.append(retry);
        root.prepend(notice);
        toastFailure(error, globalThis.t.text("workbench.tab-workspace-plugins.could-not-open-item-try-again-select-list"));
        return false;
      }
    })();
    mounting.set(root, pending);
    return pending;
  };
  // Preserve the most recent open/close intent until the actual client is listening.
  document.addEventListener(
    "molis-work:select-item",
    (event) => {
      const surface = (event.target as HTMLElement)?.closest?.<HTMLElement>("[data-work-surface]");
      const root = surface
        ? surface.hasAttribute("data-deferred-surface")
          ? surface
          : null
        : (event.target as HTMLElement)?.closest?.<HTMLElement>("[data-deferred-surface]");
      if (!root) return;
      event.stopImmediatePropagation();
      const detail = (event as CustomEvent).detail,
        placeKey = root.dataset.paneTab;
      const record = records.get(root);
      if (record && (record.placeKey !== placeKey || detail?.intent !== "restore" || detail.itemId)) releaseRecord(root, false);
      selections.set(root, { placeKey, detail });
      void prepare(root, detail?.intent === "restore" ? "restore" : "open");
    },
    true,
  );
  document.addEventListener(
    "molis-work:open-record",
    (event) => {
      const ask = (event as CustomEvent).detail;
      if (event.defaultPrevented || typeof ask?.surface !== "string" || typeof ask.reply !== "function") return;
      const root: HTMLElement = ask.root;
      if (
        !root?.isConnected ||
        root.dataset.workSurface !== ask.surface ||
        !root.hasAttribute("data-deferred-surface") ||
        root.closest<HTMLElement>("[data-surface-pool]") ||
        (root.closest<HTMLElement>("[hidden]") && !root.hasAttribute("data-surface-host")) ||
        !surfaceClient(root)?.plugin_id
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // The latest ask stands, as the latest selection does.
      releaseRecord(root, false);
      records.set(root, { ask, placeKey: root.dataset.paneTab });
      void prepare(root);
    },
    true,
  );
  const visible = () =>
    document.querySelectorAll<HTMLElement>("[data-deferred-surface]").forEach((root) => {
      if (!root.closest<HTMLElement>("[hidden], [data-surface-pool]") && root.dataset.uiClientState !== "failed") void prepare(root);
    });
  const watchTargets = new Set<HTMLElement>();
  const addWatchTarget = (target: HTMLElement | null) => {
    if (!target) return;
    for (const existing of watchTargets) {
      if (existing === target || existing.contains(target)) return;
      if (target.contains(existing)) watchTargets.delete(existing);
    }
    watchTargets.add(target);
  };
  [
    document.querySelector<HTMLElement>("[data-tab-panes]"),
    document.querySelector<HTMLElement>(".directory-content-scroll") || document.querySelector<HTMLElement>("[data-directory-panel]"),
    document.getElementById("side-panel"),
  ].forEach(addWatchTarget);
  document.querySelectorAll<HTMLElement>("[data-deferred-surface]").forEach((root) => {
    if (![...watchTargets].some((container) => container.contains(root))) {
      const holder = root.closest<HTMLElement>("[data-tab-workspace], main, [data-surface-pool]") || root.parentElement;
      addWatchTarget(holder && holder !== document.body ? holder : root);
    }
  });
  for (const target of watchTargets) {
    scope.observe(new MutationObserver(visible), target, { subtree: true, attributes: true, attributeFilter: ["hidden"], childList: true });
  }
  document.addEventListener("molis-work:place-changed", visible);
  visible();
  return { prepare, loadPlatformClient, frameAssets };
};
