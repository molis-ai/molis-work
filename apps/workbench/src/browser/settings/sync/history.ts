import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { node, namespace, type Dialogs } from "./dialogs.js";
import type { SyncPage, Action, Collection } from "./types.js";
interface HistoryPage<T, C> {
  items: T[];
  more: boolean;
  next?: C;
}
interface Version {
  current: boolean;
  revision: number;
  createdAt: string;
}
interface VersionDetail {
  value: unknown;
  key: string;
  revision: number;
  currentRevision: number;
  permanentCleanup: boolean;
}
export function historyViews(
  { root, space, request, act }: SyncPage,
  { sheet, button, confirmPermanent, appendVersion }: Dialogs,
) {
  const readText = globalThis.t.text;
  const historyList = <T, C>(
    title: string,
    read: (cursor?: C) => Promise<HistoryPage<T, C>>,
    row: (item: T, dialog: HTMLDialogElement) => HTMLElement,
  ) => {
    const spaceId = space(),
      body = node("div", ""),
      problem = node("p", "settings-form-error"),
      loading = node("p", "settings-muted mw-loading", readText("workbench.settings-sync-history.loading")),
      dialog = sheet(title, body, []);
    problem.setAttribute("role", "alert");
    problem.dataset.syncHistoryProblem = "";
    problem.hidden = true;
    body.append(problem, loading);
    let cursor: C | undefined,
      pending = false,
      count = 0,
      more: HTMLButtonElement | null = null;
    const load = async () => {
      if (pending) return;
      pending = true;
      problem.hidden = true;
      loading.hidden = false;
      if (more) more.disabled = true;
      try {
        const page = await read(cursor);
        if (!dialog.isConnected || space() !== spaceId) return;
        more?.remove();
        for (const item of page.items) {
          const entry = row(item, dialog);
          entry.style.cssText = "display:grid;grid-template-columns:minmax(0,1fr) auto";
          body.append(entry);
          count++;
        }
        if (!count)
          body.append(node("p", "settings-muted", readText("workbench.settings-sync-history.no-retained-versions")));
        if (page.more) {
          cursor = page.next;
          more = button("workbench.settings-sync-history.load-more", load);
          body.append(more);
        } else more = null;
      } catch (failure) {
        if (dialog.isConnected) {
          molisWorkRequest.show(problem, failure, readText("workbench.settings-sync.sync-temporarily-unavailable"), { retry: () => void load() });
          problem.hidden = false;
          if (!more && !stepOf(failure)) {
            more = button("common.control.retry", load);
            body.append(more);
          }
        }
      } finally {
        pending = false;
        loading.hidden = true;
        if (more) more.disabled = false;
      }
    };
    void load();
    return dialog;
  };
  const historyKey = (key: string, compact: boolean | string = false) => {
    const labelText = typeof compact === "string" && compact.trim() ? compact : key;
    const isCompact = Boolean(compact);
    const label = node(typeof compact === "string" && compact.trim() ? "span" : "code", "", labelText);
    label.style.cssText =
      "overflow-wrap:anywhere;min-width:0" +
      (isCompact ? ";white-space:nowrap;overflow:hidden;text-overflow:ellipsis" : "");
    if (isCompact) label.title = labelText;
    return label;
  };
  const cloudHistory = (collection: Collection) => {
    const ns = namespace(collection.selection),
      spaceId = space(),
      query = "?namespace=" + encodeURIComponent(ns);
    const keys = historyList<{ key: string }, string>(
      "workbench.settings-sync-history.cloud-history",
      (after) => request("/history/keys" + query + (after === undefined ? "" : "&after=" + encodeURIComponent(after))),
      (item) => {
        const entry = node("div", "sync-row");
        entry.append(
          historyKey(item.key, true),
          button("workbench.settings-sync-history.view-versions", () => {
            const versions = historyList<Version, number>(
              "workbench.settings-sync-history.cloud-history",
              (before) =>
                request(
                  "/history" +
                    query +
                    "&key=" +
                    encodeURIComponent(item.key) +
                    (before === undefined ? "" : "&before=" + before),
                ),
              (version) => {
                const row = node("div", "sync-row"),
                  label = readText(
                    version.current
                      ? "workbench.settings-sync-history.current-version-at"
                      : "workbench.settings-sync-history.version-at",
                    {
                      revision: version.revision,
                      date: { kind: "date", at: version.createdAt, style: "datetime-with-seconds" },
                    },
                  );
                row.append(
                  node("span", "", label),
                  button("workbench.settings-sync-history.details", async () => {
                    try {
                      const view = await request<VersionDetail>(
                        "/history/version" +
                          query +
                          "&key=" +
                          encodeURIComponent(item.key) +
                          "&revision=" +
                          version.revision,
                      );
                      if (!versions.isConnected || space() !== spaceId) return;
                      const body = node("div", ""),
                        text = JSON.stringify(view.value, null, 2) || "null";
                      body.append(historyKey(view.key));
                      appendVersion(body, text, "workbench.settings-sync-history.long-content-shortened-preview");
                      const value = {
                          namespace: ns,
                          key: view.key,
                          sourceRevision: view.revision,
                          revision: view.currentRevision,
                        },
                        operationId = crypto.randomUUID();
                      const close = () => {
                        versions.close();
                        keys.close();
                        requestAnimationFrame(() => {
                          if (root.isConnected && !document.querySelector("[data-sync-dialog][open]"))
                            root.querySelector<HTMLElement>("[data-sync-run]")?.focus();
                        });
                      };
                      const actions: Action[] =
                        view.revision === view.currentRevision
                          ? []
                          : [
                              [
                                readText("workbench.settings-sync-history.restore-current"),
                                async () => {
                                  await act(
                                    () => request("/history/restore", { ...value, operationId }, "POST"),
                                    false,
                                    true,
                                  );
                                  close();
                                },
                              ],
                            ];
                      if (view.permanentCleanup === true && actions.length)
                        actions.push([
                          readText("workbench.settings-sync.permanent-cleanup"),
                          () =>
                            confirmPermanent(async () => {
                              await act(
                                () => request("/history/purge", { ...value, confirm: true }, "POST"),
                                false,
                                true,
                              );
                              close();
                            }),
                        ]);
                      else if (view.permanentCleanup !== true)
                        body.append(
                          node(
                            "p",
                            "settings-muted",
                            readText(
                              "workbench.settings-sync-history.permanent-cleanup-not-available-yet-retained-content-still",
                            ),
                          ),
                        );
                      const preview = sheet("workbench.settings-sync-history.cloud-history", body, actions);
                      if (actions.length)
                        preview
                          .querySelector("footer button")!
                          .classList.replace("mw-btn--secondary", "mw-btn--primary");
                    } catch (failure) {
                      if (versions.isConnected) {
                        const problem = versions.querySelector<HTMLElement>("[data-sync-history-problem]")!;
                        problem.hidden = false;
                        molisWorkRequest.show(problem, failure, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"));
                      }
                    }
                  }),
                );
                return row;
              },
            );
          }),
        );
        return entry;
      },
    );
  };

  return { cloudHistory, historyKey };
}
