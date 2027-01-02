import { renderBadge, renderButton, renderSettingRow } from "@molis-ai/molis-work-plugin-sdk/ui";

/** GET /api/settings/deleted returns localized kinds and already scoped, restorable items. */
interface Deleted {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly place: string;
  readonly by: string;
  readonly deleted_at: string;
  readonly kept_until: string;
}

const ADDRESS = "/api/settings/deleted";

export function mount(root: HTMLElement): void {
  if (root.dataset.bound) return;
  root.dataset.bound = "true";
  const { text } = globalThis.t;
  const part = <T extends HTMLElement>(name: string) => root.querySelector<T>(`[data-deleted-${name}]`)!;
  const rows = part("rows"), search = part<HTMLInputElement>("search"), kinds = part("kinds"), problem = part("error");
  let busy = false, kind: string | undefined, items: readonly Deleted[] = [];
  const titleOf = (item: Deleted) => item.title.trim() || text("workbench.recent-deletions.untitled");

  function draw() {
    const query = search.value.trim().toLocaleLowerCase();
    const visible = items.filter(item => (kind === undefined || item.kind === kind)
      && [titleOf(item), item.place, item.by, item.kind].some(value => value.toLocaleLowerCase().includes(query)));
    part("list").hidden = !visible.length;
    part("no-match").hidden = !items.length || !!visible.length;
    rows.innerHTML = visible.map(item => {
      const title = titleOf(item);
      const days = Math.max(1, Math.ceil((Date.parse(item.kept_until) - Date.now()) / 86_400_000));
      return renderSettingRow({
        name: title, detail: item.kind ? renderBadge({ label: item.kind }) : "",
        hint: [item.place, text("workbench.recent-deletions.by", { who: item.by, at: { kind: "date", at: item.deleted_at, style: "datetime" } }),
          text("workbench.recent-deletions.days-left", { n: days })].filter(Boolean).join(" · "),
        control: renderButton({ label: text("workbench.recent-deletions.restore"), variant: "secondary",
          attrs: { "data-deleted-restore": item.id, "aria-label": text("workbench.recent-deletions.restore-named", { title }) } }),
      });
    }).join("");
    for (const button of kinds.querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.dataset.kind === kind));
  }

  async function load() {
    problem.hidden = true;
    try {
      const result = await molisWorkRequest<{ items: readonly Deleted[] }>(ADDRESS);
      if (!root.isConnected) return;
      items = result.items;
      const types = new Set(items.map(item => item.kind).filter(Boolean));
      if (kind && !types.has(kind)) kind = undefined;
      kinds.innerHTML = [undefined, ...types].map(value => renderButton({
        label: value ?? text("workbench.kit.all"), variant: "ghost", attrs: { "data-kind": value },
      })).join("");
      part("filter").hidden = !items.length;
      part("empty").hidden = !!items.length;
      draw();
    } catch (failure) {
      if (!root.isConnected) return;
      for (const name of ["filter", "list", "no-match", "empty"]) part(name).hidden = true;
      molisWorkRequest.show(problem, failure); problem.hidden = false;
    } finally { rows.removeAttribute("aria-busy"); }
  }

  search.addEventListener("input", draw);
  kinds.addEventListener("click", event => {
    const button = (event.target as HTMLElement).closest("button");
    if (button) { kind = button.dataset.kind; draw(); }
  });
  part("clear").addEventListener("click", () => {
    search.value = ""; kind = undefined; draw(); search.focus();
  });
  rows.addEventListener("click", async event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-deleted-restore]");
    const item = items.find(entry => entry.id === button?.dataset.deletedRestore);
    if (!button || !item || busy) return;
    busy = true; button.disabled = true; problem.hidden = true;
    try {
      await molisWorkRequest(ADDRESS, { method: "POST", body: { id: item.id } });
      if (!root.isConnected) return;
      window.molisToast?.(text("workbench.recent-deletions.restored", { title: titleOf(item) }));
      await load();
    } catch (failure) { molisWorkRequest.show(problem, failure); problem.hidden = false; button.disabled = false; }
    finally { busy = false; }
  });
  void load();
}
