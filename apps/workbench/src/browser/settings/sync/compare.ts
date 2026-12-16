import { comparison } from "./comparison.js";
import type { State, SyncPage, Collection, Comparison, Indicator } from "./types.js";
import { node, namespace, type Dialogs } from "./dialogs.js";
export function compareVersions({ space, request, root, act, error }: SyncPage, dialogViews: Dialogs) {
  const readText = globalThis.t.text;
  const { sheet } = dialogViews;
  const withConflictProgress = async (progress: HTMLElement, spaceId: string, work: () => Promise<State>) => {
    const control = new AbortController(),
      dialog = progress.closest("dialog")!;
    let timer: ReturnType<typeof setTimeout>;
    const stop = () => {
      control.abort();
      clearTimeout(timer);
      progress.hidden = true;
      progress.textContent = "";
    };
    const poll = async () => {
      if (control.signal.aborted) return;
      try {
        if (document.hidden) return;
        const syncing = readText("workbench.settings-sync.syncing");
        if (progress.hidden) {
          progress.textContent = syncing;
          progress.hidden = false;
        }
        const value = await molisWorkRequest<Indicator>("/api/sync?view=indicator", {
          headers: { "x-molis-sync-space": spaceId },
          signal: control.signal,
        });
        const transfer = value?.transfer;
        if (control.signal.aborted || space() !== spaceId || !value?.running || !(transfer && transfer.total > 0))
          return;
        const fraction = Math.floor((100 * transfer.done) / transfer.total) / 100;
        const text = readText("workbench.settings-sync.syncing-percent", {
          percent: globalThis.numberArg(fraction, "percent"),
        });
        if (progress.textContent !== text) progress.textContent = text;
      } catch {
        // The confirmation request reports its own outcome.
      } finally {
        if (!control.signal.aborted) timer = setTimeout(poll, 1000);
      }
    };
    dialog.addEventListener("close", stop, { once: true });
    timer = setTimeout(poll, 250);
    try {
      return await work();
    } finally {
      dialog.removeEventListener("close", stop);
      stop();
    }
  };
  return async (collection: Collection, item: { key: string; id?: string }, recovery = false) => {
    try {
      const ns = namespace(collection.selection),
        spaceId = space(),
        path = recovery
          ? "/recovery?id=" + encodeURIComponent(item.id!)
          : "/conflict?key=" + encodeURIComponent(item.key);
      const view = await request<Comparison>(path + "&namespace=" + encodeURIComponent(ns));
      if (!root.isConnected || !view || space() !== spaceId) return;
      const body = comparison(view, collection, dialogViews);
      const progress = recovery ? null : node("p", "");
      if (progress) {
        progress.hidden = true;
        progress.setAttribute("role", "status");
        progress.dataset.syncConflictProgress = "";
      }
      const choose = (choice: "local" | "remote") => () =>
        act(
          () => {
            const work = () =>
              request(
                recovery ? "/restore-recovery" : "/resolve",
                { namespace: ns, key: item.key, id: item.id, choice, revision: view.revision, state: view.state },
                "POST",
              );
            return progress && choice === "remote" ? withConflictProgress(progress, spaceId!, work) : work();
          },
          false,
          true,
        );
      sheet(
        recovery
          ? "workbench.settings-sync.restore-retained-version"
          : "workbench.settings-sync.compare-conflicting-versions",
        body,
        [
          [readText("workbench.settings-sync.keep-local-version"), choose("local")],
          [readText("workbench.settings-sync.use-cloud-version"), choose("remote")],
        ],
        progress,
      );
    } catch (failure) {
      error.hidden = false;
      molisWorkRequest.show(error, failure, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"));
    }
  };
}
