import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialsFolderPage } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type * as ui from "@molis-ai/molis-work-plugin-sdk/ui";

interface FolderBrowser {
  readonly icon: typeof ui.icon;
  readonly t: typeof ui.t;
  read(path: string, input: Record<string, unknown>): Promise<MaterialsFolderPage>;
  open(subject: ActionSubject, title: string, button: HTMLButtonElement): void;
  linked?(subject: ActionSubject): boolean;
}

/** Re-read one level on every expansion. A detached branch cannot replace its successor. */
export function toggleMatterFolder(button: HTMLElement, row: HTMLElement, id: string | undefined, browser: FolderBrowser) {
  const expanding = button.getAttribute("aria-expanded") !== "true";
  button.setAttribute("aria-expanded", String(expanding));
  if (row.nextElementSibling?.matches(".ml-branch")) row.nextElementSibling.remove();
  if (!expanding) return;
  const branch = document.createElement("div"), { icon, t } = browser;
  branch.className = "ml-branch"; row.after(branch);
  const status = (words: string) => {
    const note = document.createElement("p"); note.textContent = words; branch.append(note);
  };
  const read = async () => {
    branch.replaceChildren(); branch.setAttribute("aria-busy", "true");
    status(t.text("workbench.side-panel-files.loading-materials"));
    try {
      const page = id === undefined ? await browser.read("/api/materials/roots", {}) : await browser.read("/api/materials/browse", { folder_id: id });
      if (!branch.isConnected) return;
      branch.replaceChildren();
      for (const { subject, title } of page.entries) {
        const directory = subject.kind === "workspace_folder";
        const item = document.createElement("div"), name = document.createElement("button"), label = document.createElement("span");
        item.className = "ml-branch-row"; name.type = "button"; name.title = title;
        label.textContent = title;
        name.innerHTML = (directory ? icon("chevron-right") : "") + icon(directory ? "folder" : "note");
        name.append(label); item.append(name);
        if (directory) {
          name.setAttribute("aria-expanded", "false");
          name.onclick = () => toggleMatterFolder(name, item, subject.id, browser);
        } else {
          name.disabled = Boolean(browser.linked?.(subject));
          name.onclick = () => browser.open(subject, title, name);
        }
        if (browser.linked && !browser.linked(subject)) {
          const add = document.createElement("button");
          add.type = "button"; add.className = "mw-btn mw-btn--secondary mw-btn--sm";
          add.textContent = t.text("workbench.mainline.put-in"); add.setAttribute("aria-label", add.textContent + " " + title);
          add.onclick = () => browser.open(subject, title, add); item.append(add);
        }
        branch.append(item);
      }
      if (page.truncated) status(t.text("workbench.mainline.folder-truncated"));
      else if (!page.entries.length) status(t.text("workbench.mainline.folder-empty"));
    } catch {
      if (!branch.isConnected) return;
      branch.replaceChildren(); status(t.text("workbench.matters.contents-failed"));
      const retry = document.createElement("button");
      retry.type = "button"; retry.className = "mw-btn mw-btn--ghost mw-btn--sm"; retry.textContent = t.text("common.control.retry");
      retry.onclick = () => void read(); branch.append(retry);
    } finally { branch.removeAttribute("aria-busy"); }
  };
  void read();
}
