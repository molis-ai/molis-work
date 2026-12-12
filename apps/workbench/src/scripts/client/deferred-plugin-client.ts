import { INSTALLED_PLUGIN_BUNDLE } from "../../installed-plugin/client-asset.js";
import { PLATFORM_SURFACE_CLIENT_PATHS } from "@molis-ai/molis-work-ui-host/platform-client-paths";
import { deferredSurfaceClients } from "../../plugin-workbench.js";
import { readClientPluginDirectory, pluginFrameDeclarations } from "../../plugin-directory.js";
import { slowSurface } from "./slow-surface.js";

/**
 * Trusted Host surfaces retain their client and lifetime. Registered plugin code runs only inside its opaque frame;
 * the owner loads the shared frame bridge and never executes a plugin bundle.
 */
export const DEFERRED_PLUGIN_CLIENT_FACTORY_SCRIPT = `(host) => {
  // Each failure says what went wrong (F-21); the toast carries it, and the button on the surface only offers to load it again.
  // R8, C-10: this build binds only executable bundles. The live directory supplies their declarations.
  const packs = ${JSON.stringify(deferredSurfaceClients().map(({ id, plugin_id, bundle, assets }) => ({ id, plugin_id, bundle, assets })))};
  const readDirectory = ${readClientPluginDirectory.toString()};
  const frameDeclarations = ${pluginFrameDeclarations.toString()};
  const scripts = new Map(), mounting = new WeakMap(), selections = new WeakMap(), records = new WeakMap();
  // A record asked of a framed page that is not mounted yet (\`open-record\`) is handed to its frame once the frame listens; the
  // ask is answered \`false\` when the mount fails or the page is put away first.
  const framed = root => Boolean(root.dataset.pluginPageSource || root.dataset.pluginProducer || packs.find(pack => pack.id === (root.dataset.pluginClient || root.dataset.workSurface))?.plugin_id);
  const releaseRecord = (root, mounted) => {
    const ask = records.get(root);
    if (!ask) return;
    records.delete(root);
    if (!mounted || document.dispatchEvent(new CustomEvent('molis-work:open-record', { cancelable: true, detail: ask }))) ask.reply(false);
  };
  const scope = host.scope;
  const platformScripts = ${JSON.stringify(PLATFORM_SURFACE_CLIENT_PATHS)};
  const loadPlatformClient = id => Object.hasOwn(platformScripts, id) ? load(platformScripts[id])
    : Promise.reject(new Error(globalThis.t.text("common.child.view-entry-missing")));
  const load = url => {
    if (scope.signal.aborted) return Promise.reject(scope.signal.reason);
    if (scripts.has(url)) return scripts.get(url);
    const waiting = new Promise((resolve, reject) => {
      const script = document.createElement('script'); script.src = url;
      let settled = false;
      // No clock ends a load (decision 70): a slow one only shows the note (waiting); a request that fails still fails now.
      const finish = error => {
        if (settled) return; settled = true;
        scope.signal.removeEventListener('abort', abort); script.onload = null; script.onerror = null;
        if (error) { script.remove(); scripts.delete(url); reject(error); } else resolve();
      };
      const abort = () => finish(scope.signal.reason);
      scope.signal.addEventListener('abort', abort, { once: true });
      script.onload = () => finish();
      script.onerror = () => finish(new Error(globalThis.t.text('common.child.view-code-not-fetched')));
      document.head.append(script);
    });
    scripts.set(url, waiting); return waiting;
  };
  const slowSurface = ${slowSurface.toString()};
  // A script still being fetched after 10 s says so on the surface. It offers no reload: a second request for the same
  // script would run it twice once the first arrives (an inserted script runs even after it is removed).
  const noted = (root, pending) => {
    if (!root) return pending;
    let dismiss;
    const timer = scope.timeout(() => { if (root.isConnected && !root.closest('[hidden], [data-surface-pool]')) dismiss = slowSurface(root, globalThis.t.text); }, 10_000);
    const done = () => { scope.clearTimeout(timer); dismiss?.(); };
    return pending.then(value => { done(); return value; }, error => { done(); throw error; });
  };
  const frameAssets = async root => {
    await noted(root, load('/assets/molis-work-plugin-frame.js'));
    const assets = globalThis.molisPluginFrames.assets;
    assets.configure(host.paneMessages);
    return assets;
  };
  const settle = (root, state) => { root.inert = false; root.removeAttribute('aria-busy'); root.dataset.uiClientState = state; };
  const prepare = (root, intent = "open") => {
    if (intent === "restore" && root?.dataset.uiClientState === "failed") return Promise.resolve();
    if (!root || !root.hasAttribute('data-deferred-surface') || root.closest('[hidden], [data-surface-pool]')) return Promise.resolve();
    if (mounting.has(root)) return mounting.get(root);
    const source = root.dataset.pluginPageSource;
    const id = root.dataset.pluginClient || root.dataset.workSurface;
    const installedBundle = ${JSON.stringify(INSTALLED_PLUGIN_BUNDLE)};
    const registered = packs.find(pack => pack.id === id);
    // R8, C-10: declarative surfaces with a Host-bound producer use the platform's frame bridge.
    const base = source ? { id, plugin_id: root.dataset.installedPlugin, bundle: installedBundle, assets: [], projection: source }
      : registered || (root.dataset.pluginProducer && root.dataset.pluginOwner === id
        ? { id, plugin_id: id, bundle: installedBundle, assets: [] } : null);
    if (!base) return Promise.resolve();
    const dir = readDirectory(document).find(entry => entry.uuid === base.plugin_id);
    const viewId = root.dataset.pluginView || dir?.opening_view;
    const toolbarActions = viewId && Array.isArray(dir?.view_toolbar_actions?.[viewId]) && dir.view_toolbar_actions[viewId].length
      ? dir.view_toolbar_actions[viewId] : undefined;
    const pack = { ...base, ...frameDeclarations(dir), ...(toolbarActions ? { toolbarActions } : {}) };
    // A real reopen replaces this surface's previous failure, just as its retry button does.
    for (const retry of root.querySelectorAll(':scope > div > [data-ui-client-retry]')) retry.parentElement.remove();
    const template = root.querySelector(':scope > template[data-deferred-content]');
    if (!pack.plugin_id && template) { root.append(template.content); template.remove(); }
    root.inert = true; root.setAttribute('aria-busy', 'true'); root.dataset.uiClientState = 'loading';
    const pending = (async () => {
      try {
        if (pack.plugin_id) {
          await frameAssets(root);
          if (!root.isConnected || scope.signal.aborted) return;
          if(root.closest('[hidden], [data-surface-pool]')){mounting.delete(root);settle(root,'idle');releaseRecord(root,false);return;}
          await globalThis.molisPluginFrames.mount(root, host, pack);
        } else {
          for (const asset of pack.assets) await noted(root, load(asset));
          await noted(root, loadPlatformClient(pack.id));
          if (!root.isConnected || scope.signal.aborted) return;
          const factory = globalThis.molisWorkbenchPluginFactories?.[pack.bundle];
          if (!factory) throw new Error(globalThis.t.text('common.child.view-entry-missing'));
          factory({ ...host, root });
        }
        root.removeAttribute('data-deferred-surface'); settle(root, 'ready');
        const detail = selections.get(root);
        if (detail) {
          selections.delete(root);
          root.dispatchEvent(new CustomEvent('molis-work:select-item', { detail }));
        }
        releaseRecord(root, true);
      } catch (error) {
        releaseRecord(root, false);
        if (!root.isConnected || scope.signal.aborted) return;
        settle(root, 'failed'); mounting.delete(root);
        const notice = document.createElement('div'); notice.style.cssText = 'position:absolute;right:12px;top:12px;z-index:30';
        const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'mw-btn mw-btn--ghost';
        retry.textContent = globalThis.t.text('workbench.deferred-plugin-client.reload'); retry.title = error?.message || ''; retry.dataset.uiClientRetry = 'true';
        retry.onclick = () => { notice.remove(); void prepare(root); }; notice.append(retry); root.prepend(notice);
        host.showToast?.(error.message, true);
      }
    })(); mounting.set(root, pending); return pending;
  };
  // Preserve the most recent open/close intent until the actual client is listening.
  document.addEventListener('molis-work:select-item', event => {
    const surface = event.target?.closest?.('[data-work-surface]');
    const root = surface ? (surface.hasAttribute('data-deferred-surface') ? surface : null) : event.target?.closest?.('[data-deferred-surface]');
    if (!root) return;
    const detail = event.detail;
    selections.set(root, detail);
    event.stopImmediatePropagation(); void prepare(root, detail?.intent === "restore" ? "restore" : "open");
  }, true);
  document.addEventListener('molis-work:open-record', event => {
    const ask = event.detail;
    if (event.defaultPrevented || typeof ask?.surface !== 'string' || typeof ask.reply !== 'function') return;
    const root = [...document.querySelectorAll('[data-deferred-surface]')].find(root => root.dataset.workSurface === ask.surface
      && !root.closest('[hidden], [data-surface-pool]') && framed(root));
    if (!root) return;
    event.preventDefault(); event.stopImmediatePropagation();
    // The latest ask stands, as the latest selection does.
    records.get(root)?.reply(false);
    records.set(root, ask);
    void prepare(root);
  }, true);
  const visible = () => document.querySelectorAll('[data-deferred-surface]').forEach(root => {
    if (!root.closest('[hidden], [data-surface-pool]') && root.dataset.uiClientState !== 'failed') void prepare(root);
  });
  const watchTargets = new Set();
  const addWatchTarget = target => {
    if (!target) return;
    for (const existing of watchTargets) {
      if (existing === target || existing.contains(target)) return;
      if (target.contains(existing)) watchTargets.delete(existing);
    }
    watchTargets.add(target);
  };
  [document.querySelector('[data-tab-panes]'), document.querySelector('.directory-content-scroll') || document.querySelector('[data-directory-panel]'), document.getElementById('side-panel')].forEach(addWatchTarget);
  document.querySelectorAll('[data-deferred-surface]').forEach(root => {
    if (![...watchTargets].some(container => container.contains(root))) {
      const holder = root.closest('[data-tab-workspace], main, [data-surface-pool]') || root.parentElement;
      addWatchTarget(holder && holder !== document.body ? holder : root);
    }
  });
  for (const target of watchTargets) {
    scope.observe(new MutationObserver(visible), target, { subtree: true, attributes: true, attributeFilter: ['hidden'], childList: true });
  }
  document.addEventListener('molis-work:place-changed', visible);
  visible();
  return { prepare, loadPlatformClient, frameAssets, ready: id => prepare(document.querySelector('[data-work-surface="' + CSS.escape(id) + '"]')) };
}`;
