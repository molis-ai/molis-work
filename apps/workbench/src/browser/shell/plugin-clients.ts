import { ASSISTANT_HAND_EVENT, type AssistantHandTo, type AssistantNameable } from "@molis-ai/molis-work-contracts/services/assistant";
import type { PlacementAttachKindView, PlacementTargetPage } from "@molis-ai/molis-work-contracts/services/placement";
import { PLATFORM_SURFACE_CLIENT_PATHS } from "@molis-ai/molis-work-ui-host/platform-client-paths";
import { pluginFrameDeclarations, readClientPluginDirectory } from "../../client-directory.js";
import { toastFailure } from "../browser-utils.js";
import type { FramePack, FrameScope } from "../plugin-frame/types.js";
import { shelfSurfaceBridge } from "../shelf-bridge.js";
import { offerReload, setSurfaceState, slowSurface } from "./pane-messages.js";
import type { DeferredHost, PrepareIntent, Route } from "./ports.js";

type ScopedFrame = FrameScope & {
  timeout(run: () => void, ms: number): number;
  clearTimeout(timer: number): void;
};
type PendingRecord = { placeKey?: string; ask: { signal?: AbortSignal; reply(shown: boolean): void } };
type PendingSelection = { placeKey?: string; detail: unknown };

type PrepareSurface = (root: HTMLElement | null | undefined, request?: PrepareIntent) => Promise<boolean | FrameScope>;

// The same scope waits for a hidden place, opens the grant and owns the frame. A narrow
// pane can stay hidden indefinitely, without downloading its bundle or reporting failure.
function waitUntilShown(client: FrameScope) {
  return new Promise<void>((resolve, reject) => {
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
}

function resolveSurfaceClient(root: HTMLElement, packs: FramePack[]) {
  const source = root.dataset.pluginPageSource;
  const id = root.dataset.pluginClient || root.dataset.workSurface!;
  const registered = packs.find((pack) => pack.id === id);
  // R8, C-10: declarative surfaces with a Host-bound producer use the platform's frame bridge.
  return source
    ? { id, plugin_id: root.dataset.installedPlugin!, bundle: id, projection: source }
    : registered ||
        (root.dataset.pluginProducer && root.dataset.pluginOwner === id ? { id, plugin_id: id, bundle: id } : null);
}

function buildSurfacePack(root: HTMLElement, base: NonNullable<ReturnType<typeof resolveSurfaceClient>>) {
  const dir = readClientPluginDirectory(document).find((entry) => entry.id === base.plugin_id);
  const viewId = root.dataset.pluginView || dir?.opening_view;
  const toolbarActions =
    viewId && Array.isArray(dir?.view_toolbar_actions?.[viewId]) && dir.view_toolbar_actions[viewId].length
      ? dir.view_toolbar_actions[viewId]
      : undefined;
  return { ...base, ...pluginFrameDeclarations(dir), ...(toolbarActions ? { toolbarActions } : {}) };
}

function createScriptLoader(scope: ScopedFrame) {
  const scripts = new Map<string, Promise<void>>();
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
  const loadPlatformClient = (id: string) =>
    Object.hasOwn(PLATFORM_SURFACE_CLIENT_PATHS, id)
      ? load(PLATFORM_SURFACE_CLIENT_PATHS[id as keyof typeof PLATFORM_SURFACE_CLIENT_PATHS])
      : Promise.reject(new Error(globalThis.t.text("common.child.view-entry-missing")));
  // A script still being fetched after 10 s says so on the surface. It offers no reload: a second request would run it twice.
  const noted = <T>(root: HTMLElement, pending: Promise<T>) => {
    if (!root) return pending;
    let dismiss: (() => void) | undefined;
    const timer = scope.timeout(() => {
      if (root.isConnected && !root.closest<HTMLElement>("[hidden], [data-surface-pool]"))
        dismiss = slowSurface(root, globalThis.t.text);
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
  return [loadPlatformClient, noted, frameAssets] as const;
}

function bindDeferredObservers(
  scope: FrameScope,
  packs: FramePack[],
  prepare: PrepareSurface,
  records: WeakMap<HTMLElement, PendingRecord>,
  selections: WeakMap<HTMLElement, PendingSelection>,
  releaseRecord: (root: HTMLElement, mounted: boolean) => void,
) {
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
      if (record && (record.placeKey !== placeKey || detail?.intent !== "restore" || detail.itemId))
        releaseRecord(root, false);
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
        !resolveSurfaceClient(root, packs)?.plugin_id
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
      if (!root.closest<HTMLElement>("[hidden], [data-surface-pool]") && root.dataset.uiClientState !== "failed")
        void prepare(root);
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
  [document.querySelector<HTMLElement>("[data-tab-panes]"), document.getElementById("side-panel")].forEach(
    addWatchTarget,
  );
  document.querySelectorAll<HTMLElement>("[data-deferred-surface]").forEach((root) => {
    if (![...watchTargets].some((container) => container.contains(root))) {
      const holder = root.closest<HTMLElement>("[data-tab-workspace], main, [data-surface-pool]") || root.parentElement;
      addWatchTarget(holder && holder !== document.body ? holder : root);
    }
  });
  for (const target of watchTargets) {
    scope.observe(new MutationObserver(visible), target, {
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden"],
      childList: true,
    });
  }
  document.addEventListener("molis-work:place-changed", visible);
  visible();
}

async function mountDeferredSurface(
  host: DeferredHost,
  scope: ScopedFrame,
  mounting: WeakMap<HTMLElement, Promise<boolean | FrameScope>>,
  selections: WeakMap<HTMLElement, PendingSelection>,
  loader: ReturnType<typeof createScriptLoader>,
  releaseRecord: (root: HTMLElement, mounted: boolean) => void,
  prepare: PrepareSurface,
  root: HTMLElement,
  base: NonNullable<ReturnType<typeof resolveSurfaceClient>>,
  mountObject: Exclude<PrepareIntent, string>["mountObject"],
): Promise<boolean | FrameScope> {
  const [loadPlatformClient, noted, frameAssets] = loader;
  let client: FrameScope | null | undefined;
  try {
    if (base.plugin_id) {
      client = host.mountPluginClient(root);
      if (!client) throw new Error("View is already mounted");
      client.own(() => {
        if (!root.isConnected) releaseRecord(root, false);
      });
      if (!client.visible) await waitUntilShown(client);
      client.assertCurrent();
      setSurfaceState(root, "loading");
      await frameAssets(root);
      client.assertCurrent();
      if (!client.visible) {
        setSurfaceState(root, "idle");
        releaseRecord(root, false);
        await waitUntilShown(client);
        client.assertCurrent();
        setSurfaceState(root, "loading");
      }
      const surfaceBridge = shelfSurfaceBridge(base.plugin_id);
      const mounted = await globalThis.molisPluginFrames.mount(
        root,
        mountObject || surfaceBridge
          ? { ...host, ...(mountObject && { mountObject }), ...(surfaceBridge && { surfaceBridge }) }
          : host,
        buildSurfacePack(root, base),
        { scope: client },
      );
      client = mounted.scope;
      client.assertCurrent();
    } else {
      setSurfaceState(root, "loading");
      await noted(root, loadPlatformClient(base.id));
      if (!root.isConnected || scope.signal.aborted) return false;
      const factory = globalThis.molisWorkbenchPluginFactories?.[base.bundle] as
        | ((host: { root: HTMLElement }) => void)
        | undefined;
      if (!factory) throw new Error(globalThis.t.text("common.child.view-entry-missing"));
      factory({ ...host, root });
    }
    root.removeAttribute("data-deferred-surface");
    setSurfaceState(root, "ready");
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
    setSurfaceState(root, "failed");
    offerReload(root, () => prepare(root, { intent: "open", mountObject }));
    toastFailure(error, globalThis.t.text("workbench.tab-workspace-plugins.could-not-open-item-try-again-select-list"));
    return false;
  }
}

/**
 * Trusted Host surfaces retain their client and lifetime. Registered plugin code runs only inside its opaque frame;
 * the owner loads the shared frame bridge and never executes a plugin bundle.
 */
export const createDeferredClients = (host: DeferredHost, deferredPacks: FramePack[]) => {
  const mounting = new WeakMap<HTMLElement, Promise<boolean | FrameScope>>();
  const selections = new WeakMap<HTMLElement, PendingSelection>();
  const records = new WeakMap<HTMLElement, PendingRecord>();
  const scope = host.scope as ScopedFrame;
  const loader = createScriptLoader(scope);
  // A record asked of a framed page that is not mounted yet (`open-record`) is handed to its frame once the frame listens.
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
  const prepare: PrepareSurface = (root, request = "open") => {
    const { intent, mountObject } = typeof request === "string" ? { intent: request } : request;
    if (!root?.isConnected || scope.signal.aborted || (intent === "restore" && root.dataset.uiClientState === "failed"))
      return Promise.resolve(false);
    if (mounting.has(root)) return mounting.get(root)!;
    if (!root.hasAttribute("data-deferred-surface")) return Promise.resolve(root.dataset.uiClientState === "ready");
    const base = resolveSurfaceClient(root, deferredPacks);
    if (
      !base ||
      root.closest<HTMLElement>("[data-surface-pool]") ||
      (root.closest<HTMLElement>("[hidden]") && !(base.plugin_id && root.dataset.paneTab))
    )
      return Promise.resolve(false);
    for (const retry of root.querySelectorAll<HTMLButtonElement>(":scope > div > [data-ui-client-retry]"))
      retry.parentElement!.remove();
    const template = root.querySelector<HTMLTemplateElement>(":scope > template[data-deferred-content]");
    if (!base.plugin_id && template) {
      root.append(template.content);
      template.remove();
    }
    const pending = mountDeferredSurface(
      host, scope, mounting, selections, loader, releaseRecord, prepare, root, base, mountObject,
    );
    mounting.set(root, pending);
    return pending;
  };
  bindDeferredObservers(scope, deferredPacks, prepare, records, selections, releaseRecord);
  return { prepare, loadPlatformClient: loader[0], frameAssets: loader[2] };
};

export function bindAttachTarget(route: Route, refreshArtifactAfterWrite: (source: HTMLElement) => () => void) {
  // Targets declaring a placement_relation are read when the person opens the control, not with every detail.
  const targetReads = new WeakMap<HTMLDetailsElement, { lifetime: AbortController; choice: string }>();
  const labels = new WeakMap<HTMLOptionElement, { noun: string; target: string }>();
  const artifactTargetOf = (form: HTMLFormElement) => {
    const project_id = document.body.dataset.projectId || "";
    const ref = JSON.parse(form.dataset.artifactReference!);
    return { project_id, object: { kind: "artifact", id: ref.version_uuid, project_id } };
  };
  const showTargetFailure = (status: HTMLElement, error: unknown) =>
    molisWorkRequest.show(status, error, globalThis.t.text("common.request-client.can-t-do-that-right-now-try-again"));
  document.addEventListener(
    "toggle",
    async (event) => {
      const box = event.target;
      if (!(box instanceof HTMLDetailsElement) || !box.matches("[data-artifact-attach-target]")) return;
      // While recording, reopening shows the same choice and the same pending write.
      if (box.querySelector('button[type=submit][aria-busy=true]')) return;
      const prior = targetReads.get(box);
      prior?.lifetime.abort();
      if (!box.open) return;
      const lifetime = new AbortController();
      const form = box.querySelector<HTMLFormElement>("[data-artifact-attach-target-form]")!,
        select = box.querySelector("select")!,
        status = box.querySelector<HTMLElement>("[data-artifact-attach-target-status]")!;
      const read = { lifetime, choice: select.value || prior?.choice || "" };
      targetReads.set(box, read);
      select.onchange = () => { read.choice = select.value; };
      const submit = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
      const subject = artifactTargetOf(form);
      const pending: PlacementTargetPage[] = [];
      box.querySelector<HTMLElement>("[data-attach-more]")?.remove();
      const more = document.createElement("button");
      more.type = "button";
      more.className = "mw-btn mw-btn--ghost mw-btn--sm";
      more.dataset.attachMore = "";
      more.textContent = globalThis.t.text("workbench.placement.load-more");
      more.hidden = true;
      select.after(more);
      const placeholder = new Option(globalThis.t.text("workbench.browser-ui.loading-targets"), "");
      select.replaceChildren(placeholder);
      status.textContent = "";
      let several = false;
      const load = async (page: (typeof pending)[number]) => {
        form.ariaBusy = "true";
        submit.disabled = select.disabled = more.disabled = true;
        status.textContent = globalThis.t.text("workbench.browser-ui.loading-targets");
        try {
          const payload = await molisWorkRequest<{ kinds: PlacementAttachKindView[] }>(
            route("/api/placement/attach-targets"),
            {
              body: { ...subject, ...page },
              readOnly: true,
              signal: lifetime.signal,
              fallback: globalThis.t.text("workbench.attach-target-client.could-not-load-targets"),
            },
          );
          if (lifetime.signal.aborted) return;
          several ||= payload.kinds.length > 1;
          for (const kind of payload.kinds) {
            for (const target of kind.targets) {
              const value = JSON.stringify({ kind: kind.kind, id: target.id });
              const option = new Option(several ? kind.noun + " · " + target.title : target.title, value);
              labels.set(option, { noun: kind.noun, target: target.title });
              select.add(option);
              if (!select.value && value === read.choice) select.value = value;
            }
            if (kind.next_cursor != null) pending.push({ target_kind: kind.kind, cursor: kind.next_cursor });
          }
          more.textContent = globalThis.t.text("workbench.placement.load-more");
          status.textContent =
            select.options.length > 1 || pending.length
              ? ""
              : globalThis.t.text("workbench.attach-target-client.nothing-to-attach-yet");
        } catch (error) {
          if (lifetime.signal.aborted) return;
          pending.unshift(page);
          more.textContent = globalThis.t.text("common.recovery.retry");
          showTargetFailure(status, error);
        } finally {
          if (!lifetime.signal.aborted) {
            form.ariaBusy = null;
            placeholder.text = globalThis.t.text("workbench.browser-ui.choose-target");
            submit.disabled = select.disabled = select.options.length <= 1;
            more.hidden = !pending.length;
            more.disabled = false;
          }
        }
      };
      more.onclick = () => load(pending.shift()!);
      await load({});
    },
    true,
  );
  document.addEventListener("submit", async (event) => {
    const form = (event.target as HTMLElement).closest?.<HTMLFormElement>("[data-artifact-attach-target-form]");
    if (!form) return;
    event.preventDefault();
    const select = (form.elements as HTMLFormControlsCollection & { target: HTMLSelectElement }).target,
      chosen = select.value,
      label = labels.get(select.selectedOptions[0]!),
      more = form.querySelector<HTMLButtonElement>("[data-attach-more]"),
      button = form.querySelector<HTMLButtonElement>("button[type=submit]")!,
      status = form.querySelector<HTMLElement>("[data-artifact-attach-target-status]")!;
    if (!chosen || !label || button.disabled) return;
    const refresh = refreshArtifactAfterWrite(form);
    await globalThis.molisBusy(button, async () => {
      select.disabled = true;
      if (more) more.disabled = true;
      status.textContent = "";
      try {
        await molisWorkRequest(route("/api/placement/attach"), {
          body: { ...artifactTargetOf(form), target: JSON.parse(chosen), mode: "fixed" },
          fallback: globalThis.t.text("workbench.attach-target-client.input-was-not-recorded"),
        });
        // A full refresh would replace a later choice. Name the target of the completed write instead.
        if (form.isConnected && select.value === chosen) refresh();
        else window.molisToast?.(globalThis.t.text("workbench.placement.linked-to-target", label));
      } catch (error) {
        if (form.isConnected && select.value === chosen) showTargetFailure(status, error);
        else toastFailure(error, globalThis.t.text("workbench.attach-target-client.input-was-not-recorded"));
      } finally {
        select.disabled = false;
        if (more) more.disabled = false;
      }
    });
  });
}

/**
 * 「交给助理」 and 「交给」 each plugin that takes work here: the version shown goes along as material. A plugin is named to the Assistant in a new
 * conversation, which the person looks over and sends. Who takes work is asked once, and again when the plugins here changed.
 */
export function createHandoff(detail: HTMLElement | null | undefined, route: Route) {
  let shown = 0;
  const showHandoff = async () => {
    const mine = ++shown;
    const row = detail?.querySelector<HTMLElement>("[data-artifact-handoff]");
    if (!row) return;
    // One that cannot be read leaves 「交给助理」, where anybody can still be named.
    const names = await molisWorkRequest<AssistantNameable[]>(route("/api/assistant/names"), {}).catch(() => []);
    if (mine !== shown || !row.isConnected) return;
    row.querySelectorAll("[data-artifact-name]").forEach((button) => { button.remove(); });
    for (const { id, title } of names.filter((one) => one.plugin && !one.problem)) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mw-btn";
      button.dataset.artifactHand = title;
      button.dataset.artifactName = id;
      button.textContent = globalThis.t.text("workbench.browser-ui.hand-to-plugin", { plugin: title });
      row.append(button);
    }
  };
  document.addEventListener("molis-work:plugins-changed", () => { void showHandoff(); });
  document.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest?.<HTMLButtonElement>("[data-artifact-hand]")!;
    const row = button?.closest<HTMLElement>("[data-artifact-handoff]");
    if (!row || button.hidden || button.disabled) return;
    const title = row.dataset.artifactTitle || "",
      version = Number(row.dataset.artifactVersion);
    const shown = row
      .closest<HTMLElement>("[data-artifact-detail]")
      ?.querySelector<HTMLElement>("[data-artifact-business-preview], .artifact-document-preview");
    // The preview as shown; the Assistant keeps the beginning of a longer one and its title says so (one cut for every page message).
    const text = ((shown && shown.innerText) || title).trim();
    const about = {
      source: { surface: "artifacts", title: globalThis.t.text("workbench.handoff-client.result") },
      object: { kind: "artifact", id: row.dataset.artifactSubject!, title, version },
      materials: [
        { title: globalThis.t.text("workbench.handoff-client.result-title-version-version", { title, version }), text },
      ],
    };
    const id = button.dataset.artifactName;
    if (id) {
      const detail: AssistantHandTo = { name: { id, title: button.dataset.artifactHand! }, about };
      document.dispatchEvent(new CustomEvent(ASSISTANT_HAND_EVENT, { cancelable: true, detail }));
    } else {
      window.dispatchEvent(
        new CustomEvent("molis:assistant-message", {
          detail: { message_id: crypto.randomUUID(), purpose: "delegate", ...about },
        }),
      );
    }
  });

  return () => { void showHandoff(); };
}

interface RelatedWork {
  work_id: string;
  title?: string;
  relation: "origin" | "material" | "result";
}

const WORK_LABELS: Record<string, () => string> = {
  origin: () => globalThis.t.text("workbench.works-client.started-version"),
  material: () => globalThis.t.text("workbench.works-client.material"),
  result: () => globalThis.t.text("workbench.works-client.work-result"),
  assistant: () => globalThis.t.text("workbench.works-client.assistant-work"),
  reading: () => globalThis.t.text("workbench.works-client.reading-references"),
  incomplete: () => globalThis.t.text("workbench.works-client.references-incomplete"),
  retry: () => globalThis.t.text("common.control.retry"),
};

function labelWork(node: HTMLElement, word: string) {
  node.dataset.artifactWorkWord = word;
  node.textContent = WORK_LABELS[word]();
}

// A server source leaves a row or a retry while it matters. The Assistant arrives separately.
function updateReferenceEmpty(section: HTMLElement) {
  const works = section.querySelector<HTMLElement>("[data-artifact-works]");
  section.querySelector<HTMLElement>("[data-artifact-no-references]")!.hidden =
    !works?.dataset.complete ||
    !works.hidden ||
    !!section.querySelector<HTMLElement>("[data-artifact-reference-source]");
}

function bindReferenceSourceRetry() {
  document.addEventListener("click", (event) => {
    const retry = (event.target as HTMLElement).closest?.<HTMLButtonElement>("[data-artifact-reference-retry]");
    if (!retry) return;
    const source = retry.closest<HTMLElement>("[data-artifact-reference-source]")!,
      holder = source.closest<HTMLElement>("[data-artifact-detail]")!;
    const section = source.closest<HTMLElement>("[data-artifact-links]")!,
      path = holder.dataset.artifactFragmentPath;
    if (!path || source.getAttribute("aria-busy") === "true") return;
    const current = () =>
      source.isConnected &&
      holder.dataset.artifactFragmentPath === path &&
      holder.checkVisibility({ visibilityProperty: true });
    void globalThis
      .molisBusy(source, async () => {
        for (let attempt = 0; attempt < 2; attempt++) {
          const html = await molisWorkRequest<string>(path, {
            as: "text",
            headers: {
              "x-molis-work-fragment": "artifact-reference-source",
              "x-molis-work-reference-source": source.dataset.artifactReferenceSource!,
            },
          });
          if (!current()) return;
          const template = document.createElement("template");
          template.innerHTML = html;
          const result = template.content.querySelector<HTMLElement>("[data-artifact-reference-response]");
          if (!result || result.lang !== document.documentElement.dataset.uiLanguageTag) continue;
          const focus = document.activeElement === retry,
            target = result.querySelector<HTMLElement>("a,button") || section.querySelector("h2");
          source.replaceWith(...result.childNodes);
          updateReferenceEmpty(section);
          if (focus) target!.focus({ preventScroll: true });
          return;
        }
      })
      .catch(() => {
        /* The existing source error and its retry stay available. */
      });
  });
}

export function createWorks(detail: HTMLElement | null | undefined, route: Route) {
  bindReferenceSourceRetry();
  const loadArtifactWorks = async (known = new Map<string, RelatedWork[]>()) => {
    const box = detail!.querySelector<HTMLElement>("[data-artifact-works]");
    if (!box) return;
    let subjects: string[] = [];
    try {
      subjects = JSON.parse(box.dataset.artifactWorks || "[]");
    } catch {
      return;
    }
    const section = box.closest<HTMLElement>("[data-artifact-links]")!,
      status = section.querySelector<HTMLElement>("[data-artifact-works-status]")!;
    if (box.dataset.busy) return;
    box.dataset.busy = "true";
    delete box.dataset.complete;
    updateReferenceEmpty(section);
    const message = document.createElement("span");
    labelWork(message, "reading");
    status.replaceChildren(message);
    const missing = subjects.filter((id) => !known.has(id));
    const settled = await Promise.allSettled(
      missing.map(async (id) => {
        const payload = await molisWorkRequest<{ works: RelatedWork[] }>(
          route("/api/assistant/related?kind=artifact&id=" + encodeURIComponent(id)),
        );
        if (!Array.isArray(payload?.works)) throw Error();
        return payload.works;
      }),
    );
    if (!box.isConnected) return;
    delete box.dataset.busy;
    const failed = settled.some((result) => result.status === "rejected");
    settled.forEach((result, index) => {
      if (result.status === "fulfilled") known.set(missing[index], result.value);
    });
    const found = subjects.flatMap((id) => known.get(id) || []);
    status.replaceChildren();
    if (failed) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "mw-btn mw-btn--ghost";
      labelWork(retry, "retry");
      retry.addEventListener("click", () => {
        if (box === detail!.querySelector<HTMLElement>("[data-artifact-works]")) void loadArtifactWorks(known);
      });
      labelWork(message, "incomplete");
      status.append(message, " ", retry);
    }
    // A work can relate to the version more than once (where it started, and what it made): list it once, by its first relation.
    const works = found.filter((work) => ["origin", "material", "result"].includes(work.relation));
    const unique = works.filter((work, index) => works.findIndex((other) => other.work_id === work.work_id) === index);
    if (!failed) box.dataset.complete = "true";
    box.hidden = !unique.length;
    updateReferenceEmpty(section);
    box.querySelector("ul")!.replaceChildren(
      ...unique.map((work) => {
        const row = document.createElement("li"),
          open = document.createElement("button"),
          role = document.createElement("span");
        open.type = "button";
        open.className = "artifact-link-work";
        open.dataset.artifactOpenWork = work.work_id;
        if (work.title) open.textContent = work.title;
        else labelWork(open, "assistant");
        labelWork(role, work.relation);
        row.append(open, role);
        return row;
      }),
    );
  };
  document.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest?.<HTMLElement>("[data-artifact-open-work]");
    if (!button) return;
    document.dispatchEvent(
      new CustomEvent("molis:assistant-open", { detail: { work_id: button.dataset.artifactOpenWork } }),
    );
  });
  return loadArtifactWorks;
}
