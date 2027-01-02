import type { UiFrameLanguage, UiLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import { frameUiLanguage, isFrameUiLanguage, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { announceAppearance, prepareAppearance, readDocumentAppearance, setAppearanceScope, withDocumentDevice, type AppearanceProjection } from "../appearance-view.js";
import { installLanguageText } from "../appearance-view.js";
import type { FrameScope } from "./types.js";

function projectedAppearance(): AppearanceProjection | undefined {
  const current = readDocumentAppearance();
  return current ? { snapshot: current.snapshot, stylesheet: current.stylesheet } : undefined;
}

/** The trusted parent supplies the initial and current appearance over the existing port. */
export function frameEnvironment(port: MessagePort, scope: FrameScope, root: HTMLElement, frame: HTMLIFrameElement, page = false) {
  let sentRevision: string | undefined;
  // The pages around this document report whether it is shown through the scope; only this page's own elements are measured here.
  const visible = () => !frame.hidden && root.checkVisibility({ visibilityProperty: true }) && scope.visible;
  const publish = (shown: boolean) => {
    if (!shown) { sentRevision = undefined; return; }
    const projected = projectedAppearance();
    if (!projected || projected.snapshot.revision === sentRevision) return;
    sentRevision = projected.snapshot.revision;
    port.postMessage({ type: "environment", snapshot: projected.snapshot, skin_href: projected.stylesheet });
  };
  scope.listen(window, "molis-work:ui-environment-changed", () => publish(visible()));

  // Share only the geometry of the input slot. Its contents can temporarily
  // narrow (e.g. the return control) without moving the reading column.
  const directory = document.querySelector<HTMLElement>("[data-directory-pane]");
  const workspace = directory?.closest<HTMLElement>("[data-workspace]");
  const list = directory?.querySelector<HTMLElement>("[data-directory-list]");
  const input = page && document.querySelector<HTMLElement>("[data-work-line-slot]");
  let sentColumn: string | undefined;
  let last: { left: number; right: number; axis: number } | undefined;
  let sequence = 0, pending = 0;
  // A single page's frame has its width in pixels, against its right edge. At 100% any measurement made while the
  // directory moves would hand the child a new size before its column is ready for it.
  const hold = (width?: number) => {
    frame.style.left = width === undefined ? "0" : "auto";
    frame.style.width = width === undefined ? "100%" : `${width}px`;
  };
  const release = () => {
    hold();
    pending = 0;
    last = undefined;
    sentColumn = undefined;
  };
  const align = () => {
    if (!input || !visible() || pending) return;
    const pane = frame.closest(".tab-pane");
    if (!pane) {
      // The same page moved beside the main area: the width and the axis it had there are not its own any more.
      if (sentColumn === "side" || !frame.closest("[data-side-pane-tab]")) return;
      release();
      sentColumn = "side";
      port.postMessage({ type: "page-column", center: null, width: 0, gap: 0, frame: 0, side: true });
      return;
    }
    const at = input.getBoundingClientRect(), sheet = (frame.offsetParent ?? root).getBoundingClientRect();
    if (!at.width || !sheet.width) return;
    const split = document.body.hasAttribute("data-assistant-paired") ||
      pane.closest(".tab-workspace[data-split] .tab-workspace-panes:not([data-focused-only])");
    const axis = at.left + at.width / 2;
    const single = !split && innerWidth > 760;
    // The directory moves the sheet before an ordinary message can move the page's contents.
    // The frame keeps its previous width against the unchanged right edge until the child uses that edge.
    if (single && last && last.axis === axis && last.right === sheet.right && last.left !== sheet.left) {
      pending = ++sequence;
      port.postMessage({ type: "page-column-edge", id: pending, end: sheet.right - axis });
      return;
    }
    last = single ? { left: sheet.left, right: sheet.right, axis } : undefined;
    hold(single ? sheet.width : undefined);
    const center = split ? null : axis - sheet.left;
    const gap = innerWidth <= 760 ? Math.max(0, at.left - sheet.left) : 12;
    const key = `${center},${at.width},${gap},${sheet.width}`;
    if (key === sentColumn) return;
    sentColumn = key;
    port.postMessage({ type: "page-column", center, width: at.width, gap, frame: sheet.width });
  };
  if (input) scope.whenVisible(signal => {
    const sizes = new ResizeObserver(align);
    sizes.observe(root);
    sizes.observe(input);
    window.addEventListener("resize", align, { signal, passive: true });
    return () => { sizes.disconnect(); release(); };
  });

  return {
    initial: projectedAppearance(),
    visible,
    reset() { sentRevision = undefined; release(); },
    columnReady(id: number) {
      if (!pending || id !== pending) return;
      release();
      align();
    },
    publishState(shown: boolean) {
      const theme = Object.fromEntries(["theme", "resolvedTheme", "density", "terminalTheme", "resolvedTerminalTheme", "windowActive"]
        .map(key => [key, document.documentElement.dataset[key] ?? ""]));
      // Tell pages only whether the shared directory occupies a column. Each page still chooses its own layout.
      const directoryBeside = workspace?.dataset.directory === "open" && directory?.dataset.desktopDirectory === "root"
        && !workspace.dataset.assistantDirectory && list?.hidden === false;
      port.postMessage({ type: "state", visible: shown, theme, directoryBeside });
      if (shown) align();
      publish(shown);
    },
    observeState(state: () => void) {
      const changes = scope.observe(new MutationObserver(state), frame, { attributes: true, attributeFilter: ["hidden"] });
      changes.observe(root, { attributes: true, attributeFilter: ["hidden"] });
      changes.observe(document.documentElement, { attributes: true,
        attributeFilter: ["data-theme", "data-resolved-theme", "data-density", "data-terminal-theme", "data-resolved-terminal-theme", "data-window-active"] });
      changes.observe(document.body, { attributes: true, attributeFilter: ["data-assistant-paired"] });
      if (directory) changes.observe(directory, { attributes: true, attributeFilter: ["data-desktop-directory"] });
      if (list) changes.observe(list, { attributes: true, attributeFilter: ["hidden"] });
      if (workspace) changes.observe(workspace, { attributes: true, attributeFilter: ["data-directory", "data-assistant-directory"] });
      const tabs = document.querySelector("[data-tab-workspace]");
      if (tabs) changes.observe(tabs, { attributes: true, attributeFilter: ["data-exclusive", "data-solo", "data-split", "data-split-narrow"] });
      return changes;
    },
  };
}

/** An opaque child reads the parent's bound projection. It keeps its own last successfully rendered scope. */
export function frameAppearance(origin: string, initial: AppearanceProjection | undefined, scope: FrameScope) {
  let desired = initial, displayed = initial;
  let verified = initial?.stylesheet ? "" : initial?.snapshot.revision;
  let preparing: string | undefined, generation = 0;
  let notice: HTMLElement | undefined;
  const update = (next: AppearanceProjection | undefined) => {
    desired = next;
    if (!next) { generation += 1; preparing = undefined; return; }
    const revision = next.snapshot.revision;
    if (preparing === revision) return;
    const turn = ++generation;
    preparing = undefined;
    if (verified === revision) { notice?.remove(); return; }
    preparing = revision;
    const projection = { snapshot: next.snapshot, stylesheet: next.stylesheet ? new URL(next.stylesheet, origin).href : null };
    void prepareAppearance(projection).then(() => {
      if (turn !== generation || !scope.alive) return;
      const snapshot = withDocumentDevice(next.snapshot);
      setAppearanceScope(document.documentElement, snapshot);
      if (displayed) announceAppearance(snapshot, displayed.snapshot);
      displayed = { ...next, snapshot };
      preparing = undefined; verified = revision;
      notice?.remove();
    }, () => {
      if (turn !== generation || !scope.alive) return;
      preparing = undefined;
      if (notice?.isConnected) return;
      notice = document.createElement("div");
      notice.className = "mw-toast appearance-notice is-visible";
      const message = document.createElement("span");
      message.role = "status";
      message.textContent = uiText.text("common.appearance.window-couldnt-load-new-appearance-keeping-current-look");
      const retry = document.createElement("button");
      retry.type = "button"; retry.className = "mw-toast__action"; retry.textContent = uiText.text("common.appearance.try-again");
      retry.addEventListener("click", () => update(desired));
      notice.append(message, retry);
      document.body.append(notice);
    });
  };
  scope.own(() => { generation += 1; notice?.remove(); });
  return update;
}

/** A frame receives the page's language once, when it opens. Switching language reloads the page, so a frame never changes language in place. */
export interface FrameLanguage {
  readonly language: UiFrameLanguage;
  /** What the person calls the Assistant, for the plugin's own sentences about it. Absent: not named. */
  readonly assistant?: string;
  readonly owner: string;
  readonly packs: readonly UiLocalePack[];
}
interface BatchResult {
  readonly language: UiFrameLanguage;
  readonly shared: readonly UiLocalePack[];
  readonly owners: readonly { owner: string; pages: readonly string[]; packs: readonly UiLocalePack[] }[];
}
interface Mounted { readonly id: string; readonly owner: string }
interface PendingLanguage {
  grant: { page_id: string };
  owner: string;
  scope: FrameScope;
  accept(pack: FrameLanguage): void;
  refuse(error: unknown): void;
}
const pendingLanguages = new Map<string, PendingLanguage[]>();
export const pageLanguage = () => document.documentElement.dataset.uiLanguageTag;
const sameLanguage = (a: UiFrameLanguage, b: UiFrameLanguage) => a.tag === b.tag && a.html_lang === b.html_lang && a.intl === b.intl && a.direction === b.direction;

export function displayedLanguage(): UiFrameLanguage {
  const language = globalThis.molisWorkLanguageCatalog?.().languages.find(row => row.tag === pageLanguage());
  if (!language) throw new Error("The workbench language is not ready");
  return frameUiLanguage(language);
}

async function batchFrameLanguages(route: string, language: UiFrameLanguage, mounts: readonly Mounted[], signal?: AbortSignal): Promise<ReadonlyMap<string, FrameLanguage>> {
  if (!mounts.length) return new Map();
  const parameters = new URLSearchParams({ locale: language.tag });
  mounts.forEach(mount => parameters.append("page", mount.id));
  const result = await molisWorkRequest<BatchResult>(route + "/api/ui/locales?" + parameters, { control: true, signal });
  if (!isFrameUiLanguage(result.language) || !sameLanguage(result.language, language)
    || result.shared.some(pack => pack.owner !== "workbench" || Object.keys(pack.messages).some(key => !key.startsWith("common.")))) throw new Error("Invalid shared frame language");
  return new Map(mounts.map(mount => {
    const source = result.owners.filter(candidate => candidate.pages.includes(mount.id));
    if (source.length !== 1 || source[0]?.owner !== mount.owner || source[0].packs.some(pack => pack.owner !== mount.owner)) throw new Error("Invalid frame language owner");
    return [mount.id, { language, owner: mount.owner, packs: [...result.shared, ...source[0].packs] }];
  }));
}

async function readBatchFor(route: string, batch: readonly { entry: PendingLanguage; id: string; owner: string }[], signal: AbortSignal): Promise<ReadonlyMap<string, FrameLanguage>> {
  return batchFrameLanguages(route, displayedLanguage(), batch, signal);
}

async function flushLanguages(route: string, group: readonly PendingLanguage[]): Promise<void> {
  const held = group.map(entry => {
    try {
      const { page_id } = entry.grant;
      entry.scope.assertCurrent(); return { entry, id: page_id, owner: entry.owner };
    } catch (error) { entry.refuse(error); return null; }
  });
  const mounts = held.filter(item => item !== null);
  if (!mounts.length) return;
  const settled = new Set<PendingLanguage>();
  const refuseOne = (entry: PendingLanguage, error: unknown) => {
    if (settled.has(entry)) return;
    settled.add(entry);
    entry.refuse(error);
  };
  const acceptOne = (entry: PendingLanguage, pack: FrameLanguage) => {
    if (settled.has(entry)) return;
    settled.add(entry);
    try {
      entry.scope.assertCurrent();
      entry.accept(pack);
    } catch (error) {
      entry.refuse(error);
    }
  };
  const batchAbort = new AbortController();
  const aliveMounts = (list: typeof mounts) => list.filter(({ entry }) => !settled.has(entry) && entry.scope.alive && !entry.scope.signal.aborted);
  const unlisten = mounts.map(({ entry }) => {
    const onAbort = () => {
      refuseOne(entry, entry.scope.signal.reason ?? new DOMException("View closed", "AbortError"));
      if (!aliveMounts(mounts).length) batchAbort.abort();
    };
    entry.scope.signal.addEventListener("abort", onAbort, { once: true });
    return () => entry.scope.signal.removeEventListener("abort", onAbort);
  });
  try {
    const deliver = (list: typeof mounts, result: ReadonlyMap<string, FrameLanguage>) => {
      for (const { entry, id } of list) acceptOne(entry, result.get(id)!);
    };
    let batch = mounts;
    try {
      deliver(batch, await readBatchFor(route, batch, batchAbort.signal));
      return;
    } catch (firstError) {
      const remaining = aliveMounts(batch);
      if (!remaining.length) return;
      if (remaining.length < batch.length) {
        batch = remaining;
        try {
          deliver(batch, await readBatchFor(route, batch, batchAbort.signal));
          return;
        } catch (retryError) {
          firstError = retryError;
        }
      }
      const survivors = aliveMounts(batch);
      if (survivors.length <= 1) {
        for (const { entry } of survivors) refuseOne(entry, firstError);
        return;
      }
      // Isolate individual mounts when a single invalid page_id (e.g. 403) poisons the shared batch.
      await Promise.all(survivors.map(async item => {
        try {
          const single = await readBatchFor(route, [item], item.entry.scope.signal);
          acceptOne(item.entry, single.get(item.id)!);
        } catch (error) { refuseOne(item.entry, error); }
      }));
    }
  } finally {
    for (const stop of unlisten) stop();
  }
}

/** One parent-document read for the mounts started in this opening; the child never chooses its owner or requests a pack. */
export function openingFrameLanguage(route: string, grant: PendingLanguage["grant"], owner: string, scope: FrameScope): Promise<FrameLanguage> {
  return new Promise((accept, refuse) => {
    let group = pendingLanguages.get(route);
    if (!group) {
      group = []; pendingLanguages.set(route, group);
      const opening = group;
      setTimeout(() => { if (pendingLanguages.get(route) === opening) pendingLanguages.delete(route); void flushLanguages(route, opening); }, 0);
    }
    group.push({ grant, owner, scope, accept, refuse });
  });
}

/** The frame installs the language it opened with. Switching language reloads the page and reopens the frame. */
export function frameLanguage(initial: FrameLanguage): void {
  const { language } = initial;
  if (!isFrameUiLanguage(language)) throw new Error("View language is invalid");
  installLanguageText(language.tag, initial.packs, tag => tag === language.tag ? language.intl : undefined, () => initial.assistant);
  document.documentElement.lang = language.html_lang;
  document.documentElement.dir = language.direction;
  document.documentElement.dataset.uiLanguageTag = language.tag;
}
