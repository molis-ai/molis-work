import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { isProjectCatalog, namespace, node, showSyncError, type Action, type Collection, type Dialogs, type SyncPage } from "./dialogs.js";

interface HistoryPage<T, C> {
  items: T[];
  more: boolean;
  next?: C;
  permanentCleanup?: boolean;
}
interface Version {
  current: boolean;
  revision: number;
  createdAt: number;
}
interface VersionDetail {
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
interface CopyProject {
  project_id: string;
  display_name: string;
}
interface Trash {
  items: {
    key: string;
    title?: string;
    project: boolean;
    expiresAt: number;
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
  { sheet, button, beginRead, confirmPermanent, appendVersion }: Dialogs,
) {
  const readText = globalThis.t.text;
  const historyList = <T, C>(
    title: string,
    read: (cursor?: C) => Promise<HistoryPage<T, C>>,
    row: (item: T, dialog: HTMLDialogElement, page: HistoryPage<T, C>) => HTMLElement,
    trash = false,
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
        if (page.more && (page.next == null || page.next === cursor)) throw new Error(readText("workbench.settings-sync.sync-temporarily-unavailable"));
        const entries = page.items.map(item => {
          const entry = row(item, dialog, page);
          if (!trash) entry.style.cssText = "display:grid;grid-template-columns:minmax(0,1fr) auto";
          return entry;
        });
        more?.remove();
        body.append(...entries);
        count += entries.length;
        if (!count && !page.more) body.append(node("p", "settings-muted", readText(trash ? "workbench.settings-sync.trash-empty" : "workbench.settings-sync-history.no-retained-versions")));
        if (page.more) {
          cursor = page.next;
          more = button(trash ? "workbench.settings-sync.load-more" : "workbench.settings-sync-history.load-more", load);
          body.append(more);
        } else more = null;
      } catch (failure) {
        if (dialog.isConnected && space() === spaceId) {
          molisWorkRequest.show(problem, failure, readText("workbench.settings-sync.sync-temporarily-unavailable"), more ? undefined : { retry: () => void load() });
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
  const cloudHistory = (collection: Collection) => {
    const ns = namespace(collection.selection);
    const query = "?namespace=" + encodeURIComponent(ns);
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
              (before) => request("/history" + query + "&key=" + encodeURIComponent(item.key) + (before === undefined ? "" : "&before=" + before)),
              (version) => {
                const row = node("div", "sync-row");
                const label = readText(
                  version.current ? "workbench.settings-sync-history.current-version-at" : "workbench.settings-sync-history.version-at",
                  { revision: version.revision, date: { kind: "date", at: new Date(version.createdAt).toISOString(), style: "datetime-with-seconds" } },
                );
                row.append(
                  node("span", "", label),
                  button("workbench.settings-sync-history.details", async () => {
                    const current = beginRead(row);
                    try {
                      const view = await request<VersionDetail>("/history/version" + query + "&key=" + encodeURIComponent(item.key) + "&revision=" + version.revision);
                      if (!current()) return;
                      const body = node("div");
                      body.append(historyKey(view.key));
                      if (view.value === null) {
                        body.append(node("p", "", readText(view.revision === view.currentRevision
                          ? isProjectCatalog(collection) ? "workbench.settings-sync-projects.recycled" : "workbench.settings-sync-comparison.deleted"
                          : isProjectCatalog(collection) ? "workbench.settings-sync-projects.restore-recycled" : "workbench.settings-sync-history.restore-deletion-warning")));
                      } else appendVersion(body, JSON.stringify(view.value, null, 2), "workbench.settings-sync-history.long-content-shortened-preview");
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
                      const actions: Action[] =
                        view.revision === view.currentRevision
                          ? []
                          : [[readText(view.value === null ? "workbench.settings-sync-history.restore-deletion" : "workbench.settings-sync-history.restore-current"),
                            async () => { await act(() => request("/history/restore", { ...value, operationId }, "POST"), { propagate: true }); close(); }]];
                      if (view.permanentCleanup === true && actions.length)
                        actions.push([readText("workbench.settings-sync.permanent-cleanup"), () => confirmPermanent(
                          view.key,
                          readText("workbench.settings-sync.confirm-history-cleanup", { revision: globalThis.numberArg(view.revision, "decimal") }),
                          async () => { await act(() => request("/history/purge", { ...value, confirm: true }, "POST"), { propagate: true }); close(); },
                        )]);
                      else if (view.permanentCleanup !== true)
                        body.append(node("p", "settings-muted", readText("workbench.settings-sync-history.permanent-cleanup-not-available-yet-retained-content-still")));
                      const preview = sheet("workbench.settings-sync-history.cloud-history", body, actions);
                      if (actions.length) preview.querySelector("footer button")!.classList.replace("mw-btn--secondary", "mw-btn--primary");
                    } catch (failure) {
                      if (current()) showSyncError(versions.querySelector<HTMLElement>("[data-sync-history-problem]")!, failure);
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
  const openTrash = () => {
    const spaceId = space();
    return historyList<Trash["items"][number], number>(
      "workbench.settings-sync.trash",
      (before) => request<Trash>("/trash" + (before === undefined ? "" : "?before=" + before)),
      (item, dialog, response) => {
        const row = node("section", "settings-section");
        const problem = node("p", "settings-form-error", null, { role: "alert", hidden: true });
        const { namespace, key, revision } = item;
        const operationId = crypto.randomUUID();
        const remove = () => {
          const body = row.parentElement;
          row.remove();
          if (body && !body.querySelector("section,button") && body.querySelector<HTMLElement>(".mw-loading")?.hidden)
            body.append(node("p", "settings-muted", readText("workbench.settings-sync.trash-empty")));
        };
        const restore = button("workbench.settings-sync.restore", async () => {
          if (space() !== spaceId || !dialog.isConnected || restore.disabled) return;
          restore.disabled = true;
          problem.hidden = true;
          try {
            await act(() => request("/restore-trash", { namespace, key, revision, operationId }, "POST"), { propagate: true });
            if (space() === spaceId) remove();
          } catch (failure) {
            if (dialog.isConnected && space() === spaceId) showSyncError(problem, failure);
          } finally { restore.disabled = false; }
        });
        restore.disabled = item.canRestore === false;
        if (restore.disabled) restore.title = readText("common.error.team-policy-denied");
        row.append(
          historyKey(item.key, item.title),
          node("p", "settings-muted", readText("workbench.settings-sync.keep-until", { time: { kind: "date", at: new Date(item.expiresAt).toISOString(), style: "datetime-with-seconds" } })),
          restore, problem,
        );
        if (response.permanentCleanup === true) {
          const purge = button("workbench.settings-sync.permanent-cleanup", () =>
            confirmPermanent(
              key,
              readText(item.project ? "workbench.settings-sync.confirm-project-cleanup" : "workbench.settings-sync.confirm-permanent-cleanup"),
              async () => {
                await act(() => request("/purge-trash", { namespace, key, revision, confirm: true }, "POST"), { propagate: true });
                if (space() === spaceId) remove();
              },
            ),
          );
          purge.disabled = item.canPurge === false;
          if (purge.disabled) purge.title = readText("common.error.team-policy-denied");
          row.append(purge);
        } else row.append(node("p", "settings-muted", readText("workbench.settings-sync.permanent-cleanup-not-available-yet-retained-content-still")));
        return row;
      },
      true,
    );
  };
  return { cloudHistory, openTrash };
}

export function bindStorage(
  { root, error, space, request }: SyncPage,
  { sheet, beginRead }: Dialogs,
  openTrash: ReturnType<typeof historyViews>["openTrash"],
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
  root.querySelector<HTMLElement>("[data-sync-trash]")!.addEventListener("click", openTrash);
  const copy = root.querySelector<HTMLElement>("[data-sync-copy-local]")!;
  copy.addEventListener("click", async () => {
    const current = beginRead(copy);
    try {
      const spaceId = space();
      const title = "workbench.settings-sync.copy-local-projects";
      const { projects } = await request<{ projects: CopyProject[] }>("/copy/projects");
      const body = node("div");
      if (!current()) return;
      if (!projects.length) {
        body.append(node("p", "settings-muted", readText("workbench.settings-sync.copy-local-empty")));
        sheet(title, body, []);
        return;
      }
      let selection = 0;
      body.addEventListener("change", () => { selection++; });
      const name = (project: CopyProject, tag: "span" | "li" = "span") => {
        const label = node(tag, "", project.display_name);
        label.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere";
        return label;
      };
      for (const p of projects) {
        const l = node("label", "mw-check-row");
        l.append(node("input", "mw-check", null, { type: "checkbox", value: p.project_id }), name(p));
        body.append(l);
      }
      sheet(title, body, [
        [
          readText("workbench.settings-sync.copy-preview"),
          async () => {
            const turn = selection;
            const ids = [...body.querySelectorAll<HTMLInputElement>("input:checked")].map((el) => el.value);
            const res = await request<{ projects: CopyProject[]; preview: { fingerprint: string } }>("/copy/preview", { projectIds: ids }, "POST")
              .catch((failure) => { if (turn === selection) throw failure; });
            if (!body.isConnected || space() !== spaceId) return;
            if (!res || turn !== selection) throw new Error(readText("workbench.settings-sync.copy-selection-changed"));
            const op = crypto.randomUUID();
            const preview = node("div"), list = node("ul");
            for (const project of res.projects) list.append(name(project, "li"));
            preview.append(node("p", "settings-muted", readText("workbench.settings-sync.copy-summary", { projects: res.projects.length })), list);
            sheet(title, preview, [
              [
                readText("workbench.settings-sync.copy-confirm"),
                async () => {
                  if (!preview.closest("dialog")?.open) return;
                  await request("/copy/execute", { projectIds: ids, fingerprint: res.preview.fingerprint, operationId: op }, "POST");
                  void refresh();
                },
              ],
            ]);
          },
        ],
      ]);
    } catch (failure) {
      if (current()) showSyncError(error, failure);
    }
  });
  return function resetQuota() {
    quotaDetails.open = false;
    quotaRows.replaceChildren();
  };
}
