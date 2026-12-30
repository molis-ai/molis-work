import { actionButton, element as el } from "../elements.js";

/** `GET /api/settings/deleted` (apps/local-host/src/recent-deletions-http.ts). */
interface Deleted { readonly id: string; readonly title: string; readonly kind: string; readonly place: string; readonly by: string; readonly deleted_at: string; readonly kept_until: string }

const ADDRESS = "/api/settings/deleted";

/** 设置 › 最近删除: what anyone deleted that can still be put back, the latest first. */
export function mount(root: HTMLElement): void {
  if (root.dataset.bound) return;
  root.dataset.bound = "true";
  const { text } = globalThis.t, part = <T extends HTMLElement>(name: string) => root.querySelector<T>(`[data-deleted-${name}]`)!;
  const list = part<HTMLUListElement>("rows"), empty = part("empty"), problem = part("error");
  let busy = false;

  const draw = (items: readonly Deleted[]) => {
    list.removeAttribute("aria-busy");
    list.hidden = !items.length; empty.hidden = items.length > 0;
    list.replaceChildren(...items.map((item) => {
      const row = el("li", "up-grant"), copy = el("span", "up-grant-copy"), title = item.title.trim() || text("workbench.recent-deletions.untitled");
      const days = Math.max(1, Math.ceil((Date.parse(item.kept_until) - Date.now()) / 86_400_000));
      copy.append(el("strong", "", title), el("span", "up-grant-hint", [item.kind, item.place, text("workbench.recent-deletions.by", { who: item.by, at: { kind: "date", at: item.deleted_at, style: "datetime" } }),
        text("workbench.recent-deletions.days-left", { n: days })].filter(Boolean).join(" · ")));
      const back = actionButton(text("workbench.recent-deletions.restore"), "secondary", "sm");
      back.setAttribute("aria-label", text("workbench.recent-deletions.restore-named", { title }));
      back.addEventListener("click", () => void restore(item.id, title, back));
      row.append(copy, back);
      return row;
    }));
  };
  const load = async () => {
    problem.hidden = true;
    try {
      const { items } = await molisWorkRequest<{ items: readonly Deleted[] }>(ADDRESS);
      if (root.isConnected) draw(items);
    } catch (failure) {
      if (!root.isConnected) return;
      list.hidden = true; empty.hidden = true;
      molisWorkRequest.show(problem, failure); problem.hidden = false;
    }
  };
  const restore = async (id: string, title: string, button: HTMLButtonElement) => {
    if (busy) return;
    busy = true; button.disabled = true; problem.hidden = true;
    try {
      await molisWorkRequest(ADDRESS, { method: "POST", body: { id } });
      window.molisToast?.(text("workbench.recent-deletions.restored", { title }));
      await load();
    } catch (failure) { molisWorkRequest.show(problem, failure); problem.hidden = false; button.disabled = false; }
    finally { busy = false; }
  };
  void load();
}
