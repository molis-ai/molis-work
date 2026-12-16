import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { required } from "./dom.js";
import { gitStatus, PAGE_SIZE, paintChanges } from "./list.js";
import { reading, rowOf } from "./page.js";
import { gitRequests } from "./request.js";
import { renderGitBrowserDirectory } from "./workbench.js";
import type { DiffAnswer, GitFactoryHost, ListItem, StateAnswer } from "./types.js";

/** The directory hands the main frame only the version Git actually pinned, never a path to read on navigation. */
export function mountDirectory(host: GitFactoryHost): void {
  const { root } = host, scope = host.mountPluginClient(root);
  if (!scope) return;
  const lifetime = scope;
  root.innerHTML = renderGitBrowserDirectory(true);
  const list = required(root, "[data-git-list]"), notice = required(root, "[data-git-status]");
  const refreshButton = required<HTMLButtonElement>(root, "[data-git-refresh]"), more = required<HTMLButtonElement>(root, "[data-git-changes-more]");
  const { request } = gitRequests(host);
  let visible: AbortSignal | undefined, workspace = "", selected = "", rows: ListItem[] = [], cursor: string | null = null, read = 0, selection = 0;

  async function choose(item: ListItem, side: string): Promise<void> {
    const signal = visible, id = ++selection, folder = workspace;
    if (!signal || signal.aborted || !folder) return;
    const current = () => !signal.aborted && selection === id && workspace === folder;
    notice.textContent = globalThis.t.text("git.diff.reading");
    try {
      const answer = await request("/diff", "POST", { workspace_id: folder, path: item.path, side }, lifetime.signal) as DiffAnswer;
      if (!current()) return;
      if (answer.result.outcome !== "diff") { notice.textContent = answer.result.message ?? ""; return; }
      selected = rowOf(item, side);
      for (const row of list.querySelectorAll<HTMLElement>("[data-git-path]")) row.classList.toggle("is-selected", row.dataset.gitPath === selected);
      notice.textContent = globalThis.t.text("git.diff.as-read", { version: answer.selected.version });
      host.invalidate?.();
      host.openItem(host.pluginId, answer.selected.reference.version_uuid, item.label);
    } catch (error) { if (current()) notice.textContent = messageOf(error); }
  }

  async function load(append = false): Promise<void> {
    const signal = visible, id = ++read;
    if (!signal || signal.aborted) return;
    const current = () => !signal.aborted && read === id;
    reading({ list, refreshButton }, true);
    more.disabled = true;
    notice.textContent = globalThis.t.text("git.list.reading");
    const query = new URLSearchParams({ page_size: String(append ? PAGE_SIZE : Math.max(PAGE_SIZE, rows.length)) });
    if (append && cursor !== null) query.set("cursor", cursor);
    try {
      const state = await request("/state?" + query, "GET", undefined, signal) as StateAnswer;
      if (!current()) return;
      if (append && workspace !== state.workspace.workspace_id) return load();
      workspace = state.workspace.workspace_id;
      rows = append ? [...rows, ...state.items] : [...state.items];
      cursor = state.next_cursor;
      more.hidden = cursor === null;
      selected = state.selected ? rowOf(state.selected, state.selected.side) : "";
      notice.textContent = gitStatus(state.view);
      paintChanges({ list, lifetime, changeRows: rows, choose, selected: (item, side) => rowOf(item, side) === selected }, state.view);
    } catch (error) {
      if (!current()) return;
      if (!append) { workspace = ""; rows = []; list.replaceChildren(); more.hidden = true; }
      notice.textContent = messageOf(error);
    } finally {
      if (current()) { reading({ list, refreshButton }, false); more.disabled = false; }
    }
  }
  lifetime.listen(refreshButton, "click", () => void load());
  lifetime.listen(more, "click", () => void load(true));
  lifetime.whenVisible(signal => { visible = signal; void load(); });
  lifetime.signal.addEventListener("abort", host.onRefresh(() => load()), { once: true });
}
