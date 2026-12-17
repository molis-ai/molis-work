import { node, type Dialogs } from "./dialogs.js";
import type { SyncPage } from "./types.js";
import type { historyViews } from "./history.js";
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

export function bindStorage(
  { root, error, space, request, act }: SyncPage,
  { sheet, button, confirmPermanent }: Dialogs,
  historyKey: ReturnType<typeof historyViews>["historyKey"],
  megabytes: (bytes: number, places: number) => ReturnType<typeof globalThis.numberArg>,
  refresh: () => Promise<void>,
) {
  const readText = globalThis.t.text;
  const quotaDetails = root.querySelector<HTMLDetailsElement>("[data-sync-quota-details]")!,
    quotaRows = root.querySelector<HTMLElement>("[data-sync-quota-rows]")!;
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
      if (!rows.every(([, bytes]) => Number.isSafeInteger(bytes) && bytes >= 0))
        throw new Error("INVALID_QUOTA_BREAKDOWN");
      quotaRows.replaceChildren(
        ...rows.flatMap(([label, bytes]) => [
          node("dt", "", label),
          node("dd", "settings-muted", readText("workbench.settings-sync.megabytes", { size: megabytes(bytes, 2) })),
        ]),
      );
    } catch {
      if (generation === quotaRead && root.isConnected && quotaDetails.open && space() === activeSpace)
        quotaRows.replaceChildren(
          node("dd", "settings-muted", readText("workbench.settings-sync.sync-temporarily-unavailable")),
        );
    }
  });
  root.querySelector<HTMLElement>("[data-sync-trash]")!.addEventListener("click", async () => {
    try {
      const body = node("div", ""),
        dialog = sheet("workbench.settings-sync.trash", body, []);
      let before: number | undefined;
      const load = async () => {
        const response = await request<Trash>("/trash" + (before === undefined ? "" : "?before=" + before));
        if (!dialog.isConnected) return;
        if (!response.items.length && !body.children.length)
          body.append(node("p", "settings-muted", readText("workbench.settings-sync.trash-empty")));
        for (const item of response.items) {
          const row = node("section", "settings-section");
          row.append(
            historyKey(item.key, item.title),
            node(
              "p",
              "settings-muted",
              readText("workbench.settings-sync.keep-until", {
                time: { kind: "date", at: item.expiresAt, style: "datetime-with-seconds" },
              }),
            ),
          );
          const restore = button("workbench.settings-sync.restore", () =>
            act(
              () =>
                request(
                  "/restore-trash",
                  {
                    namespace: item.namespace,
                    key: item.key,
                    revision: item.revision,
                    operationId: crypto.randomUUID(),
                  },
                  "POST",
                ),
              false,
              true,
            ).then(() => {
              row.remove();
            }),
          );
          restore.disabled = item.canRestore === false;
          if (restore.disabled) restore.title = readText("common.error.team-policy-denied");
          row.append(restore);
          if (response.permanentCleanup === true) {
            const purge = button("workbench.settings-sync.permanent-cleanup", () =>
              confirmPermanent(async () => {
                const { namespace, key, revision } = item;
                await act(
                  () => request("/purge-trash", { namespace, key, revision, confirm: true }, "POST"),
                  false,
                  true,
                );
                row.remove();
              }),
            );
            purge.disabled = item.canPurge === false;
            if (purge.disabled) purge.title = readText("common.error.team-policy-denied");
            row.append(purge);
          } else
            row.append(
              node(
                "p",
                "settings-muted",
                readText("workbench.settings-sync.permanent-cleanup-not-available-yet-retained-content-still"),
              ),
            );
          body.append(row);
        }
        if (response.more) {
          before = response.next;
          const more = button("workbench.settings-sync.load-more", () => {
            more.remove();
            void load();
          });
          body.append(more);
        }
      };
      await load();
    } catch (failure) {
      error.hidden = false;
      molisWorkRequest.show(error, failure, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"));
    }
  });
  root.querySelector<HTMLElement>("[data-sync-copy-local]")!.addEventListener("click", async () => {
    try {
      const title = "workbench.settings-sync.copy-local-projects";
      const { projects } = await request<{ projects: { project_id: string; display_name: string }[] }>(
          "/copy/projects",
        ),
        body = node("div", "");
      if (!root.isConnected) return;
      if (!projects.length) {
        body.append(node("p", "settings-muted", readText("workbench.settings-sync.copy-local-empty")));
        sheet(title, body, []);
        return;
      }
      for (const p of projects) {
        const l = node("label", "mw-check-row"),
          c = node("input", "mw-check");
        c.type = "checkbox";
        c.value = p.project_id;
        l.append(c, node("span", "", p.display_name));
        body.append(l);
      }
      sheet(title, body, [
        [
          readText("workbench.settings-sync.copy-preview"),
          async () => {
            const ids = [...body.querySelectorAll<HTMLInputElement>("input:checked")].map((el) => el.value),
              res = await request<{ projects: unknown[]; preview: { fingerprint: string } }>(
                "/copy/preview",
                { projectIds: ids },
                "POST",
              ),
              op = crypto.randomUUID();
            const pBody = node(
              "p",
              "settings-muted",
              readText("workbench.settings-sync.copy-summary", { projects: res.projects.length }),
            );
            sheet("workbench.settings-sync.copy-local-projects", pBody, [
              [
                readText("workbench.settings-sync.copy-confirm"),
                async () => {
                  await request(
                    "/copy/execute",
                    { projectIds: ids, fingerprint: res.preview.fingerprint, operationId: op },
                    "POST",
                  );
                  void refresh();
                },
              ],
            ]);
          },
        ],
      ]);
    } catch (failure) {
      error.hidden = false;
      molisWorkRequest.show(error, failure, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"));
    }
  });

  return function resetQuota() {
    quotaDetails.open = false;
    quotaRows.replaceChildren();
  };
}
