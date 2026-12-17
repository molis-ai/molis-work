import { node, type Dialogs } from "./dialogs.js";
import type { SyncPage } from "./types.js";
interface Project {
  project_id: string;
  display_name: string;
  recycled: boolean;
  canChange?: boolean;
}
/**
 * Uses the same settings lifetime and request gate. Moving a project to the trash and restoring it are one click each,
 * with no confirmation sheet: after either, the row offers the opposite button, which is the undo (D-16).
 */
export function bindProjects({ root, space, request, error }: SyncPage, { sheet, button }: Dialogs) {
  const readText = globalThis.t.text;
  root.querySelector<HTMLElement>("[data-sync-projects]")!.addEventListener("click", async () => {
    try {
      const response = await request<{ items: Project[] }>("/recycle", undefined, "GET", "/api/settings/projects"),
        spaceId = space(),
        body = node("div", "");
      if (!root.isConnected) return;
      if (!response.items.length)
        body.append(node("p", "settings-muted", readText("workbench.settings-sync-projects.no-projects")));
      const renderRow = (row: HTMLElement, item: Project) => {
        const operationId = crypto.randomUUID(),
          problem = node("p", "settings-form-error");
        problem.setAttribute("role", "alert");
        problem.hidden = true;
        row.replaceChildren(
          node("h3", "", item.display_name),
          node(
            "p",
            "settings-muted",
            readText(
              item.recycled ? "workbench.settings-sync-projects.recycled" : "workbench.settings-sync-projects.ok",
            ),
          ),
          node(
            "p",
            "settings-muted",
            readText(
              item.recycled
                ? "workbench.settings-sync-projects.restoring-does-not-start-tasks-terminals"
                : "workbench.settings-sync-projects.project-content-retained-deletion-will-propagate-after-synchroni",
            ),
          ),
          button(
            item.recycled
              ? "workbench.settings-sync-projects.restore-project"
              : "workbench.settings-sync-projects.move-trash",
            async () => {
              problem.hidden = true;
              try {
                if (space() !== spaceId)
                  throw new Error(readText("workbench.settings-sync-projects.synchronization-state-changed"));
                // A retry after a failure reuses this row's operation id, so the Host answers it from its receipt.
                const next = await request<Project>(
                  "/" + encodeURIComponent(item.project_id) + "/recycle",
                  { recycled: !item.recycled, operation_id: operationId },
                  "POST",
                  "/api/settings/projects",
                );
                if (row.isConnected) renderRow(row, next);
                root.querySelector<HTMLElement>("[data-sync-reload]")!?.click();
              } catch (failure) {
                molisWorkRequest.show(problem, failure, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"));
                problem.hidden = false;
              }
            },
          ),
          problem,
        );
        const change = row.querySelector("button")!;
        change.disabled = item.canChange === false;
        if (change.disabled) change.title = readText("common.error.team-policy-denied");
      };
      for (const item of response.items) {
        const row = node("section", "settings-section");
        renderRow(row, item);
        body.append(row);
      }
      sheet("workbench.settings-sync-projects.project-recycle-bin", body, []);
    } catch (failure) {
      error.hidden = false;
      molisWorkRequest.show(error, failure, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"));
    }
  });
}
