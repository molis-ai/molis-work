import type { DirectoryListRow } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import type { TextDirectoryGroup, TextDirectoryRow } from "@molis-ai/molis-work-design-system/workspace-frame";
import { subscribeShellEvents } from "../shell-event-stream.js";
import type { BarMenus } from "../shell/bar-menus.js";
import type { PublishSubject } from "./to-publish.js";
import type { Route, ShowToast } from "../shell/ports.js";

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
