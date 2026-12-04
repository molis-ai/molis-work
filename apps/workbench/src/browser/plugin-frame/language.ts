import type { UiFrameLanguage, UiLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import { frameUiLanguage, isFrameUiLanguage } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FrameScope } from "./types.js";

/** A frame receives the page's language once, when it opens. Switching language reloads the page, so a frame never changes language in place. */
export interface FrameLanguage {
  readonly language: UiFrameLanguage;
  readonly owner: string;
  readonly packs: readonly UiLocalePack[];
}
interface BatchResult {
  readonly language: UiFrameLanguage;
  readonly shared: readonly UiLocalePack[];
  readonly owners: readonly { owner: string; pages: readonly string[]; embedded: readonly string[]; packs: readonly UiLocalePack[] }[];
}
interface Mounted { readonly id: string; readonly owner: string }
export interface FrameStageWords { readonly title: string; readonly description: string }
interface Pending {
  grant: { page_id: string };
  owner: string;
  scope: FrameScope;
  accept(pack: FrameLanguage): void;
  refuse(error: unknown): void;
}
const pending = new Map<string, Pending[]>();
export const pageLanguage = () => document.documentElement.dataset.uiLanguageTag;
const sameLanguage = (a: UiFrameLanguage, b: UiFrameLanguage) => a.tag === b.tag && a.html_lang === b.html_lang && a.intl === b.intl && a.direction === b.direction;

/** Only this surface's already projected title and description go to the child. */
export function frameStageWords(root: HTMLElement, fallback = root.dataset.workSurface ?? root.dataset.directoryPanel ?? ""): FrameStageWords {
  const title = root.dataset.workSurfaceLabel ?? fallback;
  const frame = root.querySelector<HTMLIFrameElement>(":scope > iframe[data-plugin-frame]");
  if (frame && frame.title !== title) frame.title = title;
  return { title: JSON.stringify(title), description: JSON.stringify(root.dataset.workSurfaceDescription ?? "") };
}

function displayedLanguage(): UiFrameLanguage {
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
    const embedded = result.owners.filter(candidate => candidate.embedded.includes(mount.id));
    if (embedded.some(item => item.owner === mount.owner || item.packs.some(pack => pack.owner !== item.owner))) throw new Error("Invalid embedded frame language owner");
    return [mount.id, { language, owner: mount.owner, packs: [...result.shared, ...source[0].packs, ...embedded.flatMap(item => item.packs)] }];
  }));
}

async function readBatchFor(route: string, batch: readonly { entry: Pending; id: string; owner: string }[], signal: AbortSignal): Promise<ReadonlyMap<string, FrameLanguage>> {
  return batchFrameLanguages(route, displayedLanguage(), batch, signal);
}

async function flush(route: string, group: readonly Pending[]): Promise<void> {
  const held = group.map(entry => {
    try {
      const { page_id } = entry.grant;
      entry.scope.assertCurrent(); return { entry, id: page_id, owner: entry.owner };
    } catch (error) { entry.refuse(error); return null; }
  });
  const mounts = held.filter(item => item !== null);
  if (!mounts.length) return;
  const settled = new Set<Pending>();
  const refuseOne = (entry: Pending, error: unknown) => {
    if (settled.has(entry)) return;
    settled.add(entry);
    entry.refuse(error);
  };
  const acceptOne = (entry: Pending, pack: FrameLanguage) => {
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
export function openingFrameLanguage(route: string, grant: Pending["grant"], owner: string, scope: FrameScope): Promise<FrameLanguage> {
  return new Promise((accept, refuse) => {
    let group = pending.get(route);
    if (!group) {
      group = []; pending.set(route, group);
      const opening = group;
      setTimeout(() => { if (pending.get(route) === opening) pending.delete(route); void flush(route, opening); }, 0);
    }
    group.push({ grant, owner, scope, accept, refuse });
  });
}
