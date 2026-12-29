import type { DirectoryListRow } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import type { TextDirectoryGroup, TextDirectoryRow } from "@molis-ai/molis-work-design-system/workspace-frame";
import { subscribeShellEvents } from "../shell-event-stream.js";
import type { BarMenus } from "../shell/bar-menus.js";
import type { Route, ShowToast } from "../shell/ports.js";
import type { PublishingClient } from "./entry.js";

/** An object of the personal space, as its owner names it. */
export interface PublishSubject {
  readonly kind: string;
  readonly id: string;
}
export interface ToPublishItem extends PublishSubject {
  readonly title: string;
}
interface Kept {
  readonly items: readonly ToPublishItem[];
  /** The projects the person ticked or unticked themselves for what is here now; the rest follow what uses it already. */
  readonly ticks: Readonly<Record<string, boolean>>;
}

/** Named as the workbench's own keys are, so it is kept apart per account and goes when the account leaves (account-cache.ts). */
const KEY = "molis-work-publishing:waiting";
const NOTHING: Kept = { items: [], ticks: {} };
export const sameSubject = (one: PublishSubject, other: PublishSubject) => one.kind === other.kind && one.id === other.id;

/**
 * What the person has put aside to publish (decision 105): originals, not versions, so what they write until they press Publish goes
 * along. It is this person's on this computer and stays until it is published or taken out, through another space or a restart.
 */
export function createToPublish(changed: () => void) {
  const read = (): Kept => {
    try {
      const kept = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Kept> | null;
      if (!Array.isArray(kept?.items)) return NOTHING;
      return { items: kept.items, ticks: kept.ticks ?? {} };
    } catch {
      return NOTHING;
    }
  };
  let kept = read(), draft = 0;
  const has = (subject: PublishSubject) => kept.items.some((item) => sameSubject(item, subject));
  const write = (next: Kept) => {
    if (!next.items.length) draft++;
    kept = next.items.length ? next : NOTHING;
    try {
      if (kept.items.length) localStorage.setItem(KEY, JSON.stringify(kept));
      else localStorage.removeItem(KEY);
    } catch {
      /* It still holds while this page is open. */
    }
    changed();
  };
  // The same list in another window of the workbench.
  addEventListener("storage", (event) => {
    if (event.key !== KEY && event.key !== null) return;
    const next = read();
    if (!next.items.some(has)) draft++;
    kept = next;
    changed();
  });
  return {
    // A pending project name belongs to this batch, even if the same object is put back after clearing it.
    draft: () => draft,
    items: () => kept.items,
    ticks: () => kept.ticks,
    has,
    put: (...items: ToPublishItem[]) => write({ ...kept, items: [...kept.items, ...items.filter((item) => !has(item))] }),
    take: (...subjects: PublishSubject[]) =>
      write({ ...kept, items: kept.items.filter((item) => !subjects.some((subject) => sameSubject(item, subject))) }),
    tick: (project: string, on: boolean) => write({ ...kept, ticks: { ...kept.ticks, [project]: on } }),
    /** The choice of projects was for what has just been sent; what is put here next starts afresh. */
    chosenAgain: () => { draft++; write({ ...kept, ticks: {} }); },
  };
}
export type ToPublish = ReturnType<typeof createToPublish>;

export interface PublishingHost {
  readonly route: Route;
  readonly menus: BarMenus;
  readonly showToast: ShowToast;
  /** Opens an object where its owner shows it. */
  openObject(subject: PublishSubject): Promise<boolean>;
  /** The kinds the plugins of this page publish; of one plugin, the ones it does. */
  kinds(plugin?: string): readonly string[];
  /** What the directory or a page's header says about publishing changed: it is drawn again. */
  changed(): void;
}

/**
 * What publishing adds to the directory (decision 105): in the personal space, what can be put aside to publish and where it went; in a
 * project, the group of what was published to it.
 */
export interface DirectoryPublishing {
  groups(): TextDirectoryGroup[];
  row(row: DirectoryListRow): Pick<TextDirectoryRow, "note" | "key">;
  /** A press on something it drew, and whether that leads away from the list; null when it drew nothing there. */
  act(target: HTMLElement): "stays" | "goes" | null;
  /** The directory came into sight. */
  shown(): void;
}

/** Tracks monotonic read generations with an AbortController so late answers or rejections never overwrite newer state. */
export function latestRead() {
  let seq = 0;
  let current: AbortController | null = null;
  return {
    begin() {
      current?.abort();
      const controller = (current = new AbortController());
      const id = ++seq;
      return {
        signal: controller.signal,
        isCurrent: () => id === seq && !controller.signal.aborted,
      };
    },
    abort() {
      seq++;
      current?.abort();
      current = null;
    },
  };
}

/** One of the publishing routes. Looking is asked as a read, so a connection that drops while looking is never taken for an unknown write. */
export const publishingRequest =
  (route: Route) =>
  <T>(path: string, body: unknown, options: { signal?: AbortSignal; look?: boolean } = {}) =>
    molisWorkRequest<T>(route("/api/publishing/" + path), { body, signal: options.signal, ...(options.look ? { readOnly: true } : {}) });
export type PublishingRequest = ReturnType<typeof publishingRequest>;

/** The owner the Host names when a space's kept versions changed (`keptVersionsChanged`): publishing, choosing a version and withdrawing all say so. */
const KEPT_VERSIONS = "system.artifacts";
export function onPublishingChanged(changed: () => void) {
  let waiting: ReturnType<typeof setTimeout> | undefined;
  subscribeShellEvents({
    frame(frame) {
      if (frame.kind !== "reset" && !(frame.kind === "invalidate" && frame.plugin_uuid === KEPT_VERSIONS)) return;
      clearTimeout(waiting);
      waiting = setTimeout(changed, 200);
    },
  });
}

declare global {
  var molisWorkPublishing: PublishingClient | undefined;
}

let loading: Promise<PublishingClient> | null = null;
/** The publish window, where something went, and the page a project reads a version on: one program, fetched the first time any of them opens. */
export function loadPublishing(): Promise<PublishingClient> {
  return (loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/assets/molis-work-publishing.js";
    script.onload = () => resolve(globalThis.molisWorkPublishing!);
    script.onerror = () => {
      script.remove();
      loading = null;
      reject(new Error("Publishing program did not load"));
    };
    document.head.append(script);
  }));
}
