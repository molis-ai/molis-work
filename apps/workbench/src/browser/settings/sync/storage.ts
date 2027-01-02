import type { SyncHistoryRetention } from "@molis-ai/molis-work-contracts/modules/sync-replication";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { namespace, node, showSyncError, type Action, type Collection, type Dialogs, type SyncPage } from "./dialogs.js";

interface HistoryPage<T, C> {
  items: T[];
  more: boolean;
  next?: C;
}
interface Version extends SyncHistoryRetention {
  action: "archive" | "write" | "restore";
  current: boolean;
  revision: number;
  createdAt: number;
}
interface VersionDetail extends SyncHistoryRetention {
  createdAt: number;
  preview?: { title: string; content: string };
  value: unknown;
  key: string;
  revision: number;
  currentRevision: number;
  permanentCleanup: boolean;
}
interface Quota {
  currentBytes: number;
  trashBytes: number;
  historyBytes: number;
  reservedAttachmentBytes: number;
}
interface Trash {
  items: {
    key: string;
    title?: string;
    expiresAt: string;
    namespace: string;
    revision: number;
    canRestore?: boolean;
    canPurge?: boolean;
  }[];
  more: boolean;
  next?: number;
  permanentCleanup?: boolean;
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
    const spaceId = space();
    const body = node("div");
    const problem = node("p", "settings-form-error", null, { role: "alert", hidden: true });
    problem.dataset.syncHistoryProblem = "";
    const loading = node("p", "settings-muted mw-loading", readText("workbench.settings-sync-history.loading"));
    const dialog = sheet(title, body, []);
    body.append(problem, loading);
    let cursor: C | undefined;
    let pending = false;
    let count = 0;
    let more: HTMLButtonElement | null = null;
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
        if (!count) body.append(node("p", "settings-muted", readText("workbench.settings-sync-history.no-retained-versions")));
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
    label.style.cssText = "overflow-wrap:anywhere;min-width:0" + (isCompact ? ";white-space:nowrap;overflow:hidden;text-overflow:ellipsis" : "");
    if (isCompact) label.title = labelText;
    return label;
  };
  const date = (ms: number) => ({ kind: "date" as const, at: new Date(ms).toISOString(), style: "datetime-with-seconds" as const });
  const describe = (version: Version) => {
    const info = node("div");
    info.append(node("span", "", readText(
      version.current ? "workbench.settings-sync-history.current-version-at" : "workbench.settings-sync-history.version-at",
      { revision: version.revision, date: date(version.createdAt) },
    )));
    const retention = version.action === "archive" ? readText("workbench.settings-sync-history.conflict-copy")
      : version.pinned ? readText("workbench.settings-sync-history.pinned")
      : version.retainedUntil ? readText("workbench.settings-sync.keep-until", { time: date(version.retainedUntil) }) : "";
    if (retention) info.append(node("p", "settings-muted", retention));
    return info;
  };
  // The service checks every read and restore. Also dismiss a preview that
  // stays open across its deadline, including when a suspended tab resumes.
  const watchDeadline = (preview: HTMLDialogElement, row: HTMLElement, until: number) => {
    let timer: number | undefined;
    const check = () => {
      window.clearTimeout(timer);
      if (!preview.open) return;
      const left = until - Date.now();
      if (left <= 0) {
        row.replaceChildren(node("span", "settings-muted", readText("workbench.settings-sync-history.expired")));
        preview.close();
      } else timer = window.setTimeout(check, Math.min(left, 2147483647));
    };
    document.addEventListener("visibilitychange", check);
    preview.addEventListener("close", () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    }, { once: true });
    check();
  };
  const cloudHistory = (collection: Collection) => {
    const ns = namespace(collection.selection);
    const spaceId = space();
    const query = "?namespace=" + encodeURIComponent(ns);
    // Resolve labels one at a time. A packed record with attachments waits for an explicit inspection.
    let labels = Promise.resolve();
    const keys = historyList<{ key: string; canPreview: boolean; currentRevision: number; retainedAt: number }, string>(
      "workbench.settings-sync-history.cloud-history",
      (after) => request("/history/keys" + query + (after === undefined ? "" : "&after=" + encodeURIComponent(after))),
      (item, dialog) => {
        const entry = node("div", "sync-row");
        const path = "/history/version" + query + "&key=" + encodeURIComponent(item.key) + "&revision=";
        const label = historyKey(item.key, item.canPreview
          ? readText("workbench.settings-sync-history.item-at", { name: collection.title, date: date(item.retainedAt) }) : true);
        if (item.canPreview) labels = labels.then(async () => {
          if (!dialog.open || space() !== spaceId) return;
          const result = await request<{ title?: string }>(path + item.currentRevision + "&label=1");
          if (result.title && dialog.open && space() === spaceId) label.textContent = label.title = result.title;
        }).catch((failure) => {
          if (dialog.open && space() === spaceId) showSyncError(dialog.querySelector<HTMLElement>("[data-sync-history-problem]")!, failure);
        });
        entry.append(
          label,
          button("workbench.settings-sync-history.view-versions", () => {
            const versions = historyList<Version, number>(
              "workbench.settings-sync-history.cloud-history",
              (before) => request("/history" + query + "&key=" + encodeURIComponent(item.key) + (before === undefined ? "" : "&before=" + before)),
              (version) => {
                const row = node("div", "sync-row");
                row.append(
                  describe(version),
                  button("workbench.settings-sync-history.details", async () => {
                    try {
                      const view = await request<VersionDetail>(path + version.revision);
                      if (!versions.open || !keys.open || space() !== spaceId) return;
                      const body = node("div");
                      const text = view.preview
                        ? view.preview.content || readText("workbench.settings-sync-history.no-text")
                        : JSON.stringify(view.value, null, 2) || "null";
                      body.append(historyKey(view.key, view.preview?.title || label.textContent || true),
                        describe({ ...version, ...view, current: view.revision === view.currentRevision }));
                      appendVersion(body, text, "workbench.settings-sync-history.long-content-shortened-preview");
                      const value = { namespace: ns, key: view.key, sourceRevision: view.revision, revision: view.currentRevision };
                      const operationId = crypto.randomUUID();
                      const close = () => {
                        versions.close();
                        keys.close();
                        requestAnimationFrame(() => {
                          if (root.isConnected && !document.querySelector("[data-sync-dialog][open]"))
                            root.querySelector<HTMLElement>("[data-sync-run]")?.focus();
                        });
                      };
                      const actions: Action[] = [];
                      if (view.revision !== view.currentRevision) {
                        body.append(node("p", "settings-muted", readText("workbench.settings-sync-history.restore-explanation")));
                        actions.push([readText("workbench.settings-sync-history.restore-current"), async () => {
                          await act(() => request("/history/restore", { ...value, operationId }, "POST"), false, true);
                          if (root.isConnected && space() === spaceId) {
                            close();
                            window.molisToast?.(readText("workbench.settings-sync-history.restored"));
                          }
                        }]);
                      }
                      if (view.permanentCleanup === true && actions.length)
                        actions.push([readText("workbench.settings-sync.permanent-cleanup"), () => confirmPermanent(async () => { await act(() => request("/history/purge", { ...value, confirm: true }, "POST"), false, true); close(); })]);
                      else if (view.permanentCleanup !== true)
                        body.append(node("p", "settings-muted", readText("workbench.settings-sync-history.permanent-cleanup-not-available-yet-retained-content-still")));
                      const preview = sheet("workbench.settings-sync-history.cloud-history", body, actions);
                      if (view.retainedUntil) watchDeadline(preview, row, view.retainedUntil);
                      if (actions.length) preview.querySelector("footer button")!.classList.replace("mw-btn--secondary", "mw-btn--primary");
                    } catch (failure) {
                      if (versions.isConnected) showSyncError(versions.querySelector<HTMLElement>("[data-sync-history-problem]")!, failure);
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

export function bindStorage(
  { root, error, space, request, act }: SyncPage,
  { sheet, button, confirmPermanent }: Dialogs,
  historyKey: ReturnType<typeof historyViews>["historyKey"],
  megabytes: (bytes: number, places: number) => ReturnType<typeof globalThis.numberArg>,
  refresh: () => Promise<void>,
) {
  const readText = globalThis.t.text;
  const quotaDetails = root.querySelector<HTMLDetailsElement>("[data-sync-quota-details]")!;
  const quotaRows = root.querySelector<HTMLElement>("[data-sync-quota-rows]")!;
  let quotaRead = 0;
  quotaDetails.addEventListener("toggle", async () => {
    const generation = ++quotaRead;
    const activeSpace = space();
    if (!quotaDetails.open || !activeSpace) return;
    quotaRows.replaceChildren(node("dd", "settings-muted", readText("workbench.settings-sync.loading")));
    try {
      const breakdown = await request<Quota>("/quota");
      if (generation !== quotaRead || !root.isConnected || !quotaDetails.open || space() !== activeSpace) return;
      const rows: [string, number][] = [
        [readText("workbench.settings-sync.quota-current"), breakdown.currentBytes],
        [readText("workbench.settings-sync.quota-trash"), breakdown.trashBytes],
        [readText("workbench.settings-sync.quota-history"), breakdown.historyBytes],
        [readText("workbench.settings-sync.quota-attachments"), breakdown.reservedAttachmentBytes],
      ];
      if (!rows.every(([, bytes]) => Number.isSafeInteger(bytes) && bytes >= 0)) throw new Error("INVALID_QUOTA_BREAKDOWN");
      quotaRows.replaceChildren(
        ...rows.flatMap(([label, bytes]) => [node("dt", "", label), node("dd", "settings-muted", readText("workbench.settings-sync.megabytes", { size: megabytes(bytes, 2) }))]),
      );
    } catch {
      if (generation === quotaRead && root.isConnected && quotaDetails.open && space() === activeSpace)
        quotaRows.replaceChildren(node("dd", "settings-muted", readText("workbench.settings-sync.sync-temporarily-unavailable")));
    }
  });
  root.querySelector<HTMLElement>("[data-sync-trash]")!.addEventListener("click", async () => {
    try {
      const body = node("div");
      const dialog = sheet("workbench.settings-sync.trash", body, []);
      let before: number | undefined;
      const load = async () => {
        const response = await request<Trash>("/trash" + (before === undefined ? "" : "?before=" + before));
        if (!dialog.isConnected) return;
        if (!response.items.length && !body.children.length) body.append(node("p", "settings-muted", readText("workbench.settings-sync.trash-empty")));
        for (const item of response.items) {
          const row = node("section", "settings-section");
          row.append(
            historyKey(item.key, item.title),
            node("p", "settings-muted", readText("workbench.settings-sync.keep-until", { time: { kind: "date", at: item.expiresAt, style: "datetime-with-seconds" } })),
          );
          const restore = button("workbench.settings-sync.restore", () =>
            act(() => request("/restore-trash", { namespace: item.namespace, key: item.key, revision: item.revision, operationId: crypto.randomUUID() }, "POST"), false, true).then(() => row.remove()),
          );
          restore.disabled = item.canRestore === false;
          if (restore.disabled) restore.title = readText("common.error.team-policy-denied");
          row.append(restore);
          if (response.permanentCleanup === true) {
            const purge = button("workbench.settings-sync.permanent-cleanup", () =>
              confirmPermanent(async () => {
                const { namespace, key, revision } = item;
                await act(() => request("/purge-trash", { namespace, key, revision, confirm: true }, "POST"), false, true);
                row.remove();
              }),
            );
            purge.disabled = item.canPurge === false;
            if (purge.disabled) purge.title = readText("common.error.team-policy-denied");
            row.append(purge);
          } else row.append(node("p", "settings-muted", readText("workbench.settings-sync.permanent-cleanup-not-available-yet-retained-content-still")));
          body.append(row);
        }
        if (response.more) {
          before = response.next;
          const more = button("workbench.settings-sync.load-more", () => { more.remove(); void load(); });
          body.append(more);
        }
      };
      await load();
    } catch (failure) {
      showSyncError(error, failure);
    }
  });
  root.querySelector<HTMLElement>("[data-sync-copy-local]")!.addEventListener("click", async () => {
    try {
      const title = "workbench.settings-sync.copy-local-projects";
      const { projects } = await request<{ projects: { project_id: string; display_name: string }[] }>("/copy/projects");
      const body = node("div");
      if (!root.isConnected) return;
      if (!projects.length) {
        body.append(node("p", "settings-muted", readText("workbench.settings-sync.copy-local-empty")));
        sheet(title, body, []);
        return;
      }
      for (const p of projects) {
        const l = node("label", "mw-check-row");
        l.append(node("input", "mw-check", null, { type: "checkbox", value: p.project_id }), node("span", "", p.display_name));
        body.append(l);
      }
      sheet(title, body, [
        [
          readText("workbench.settings-sync.copy-preview"),
          async () => {
            const ids = [...body.querySelectorAll<HTMLInputElement>("input:checked")].map((el) => el.value);
            const res = await request<{ projects: unknown[]; preview: { fingerprint: string } }>("/copy/preview", { projectIds: ids }, "POST");
            const op = crypto.randomUUID();
            sheet("workbench.settings-sync.copy-local-projects", node("p", "settings-muted", readText("workbench.settings-sync.copy-summary", { projects: res.projects.length })), [
              [
                readText("workbench.settings-sync.copy-confirm"),
                async () => {
                  await request("/copy/execute", { projectIds: ids, fingerprint: res.preview.fingerprint, operationId: op }, "POST");
                  void refresh();
                },
              ],
            ]);
          },
        ],
      ]);
    } catch (failure) {
      showSyncError(error, failure);
    }
  });
  return function resetQuota() {
    quotaDetails.open = false;
    quotaRows.replaceChildren();
  };
}
