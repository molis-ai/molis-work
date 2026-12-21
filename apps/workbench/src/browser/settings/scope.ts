export function scopeViews(
  el: <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string | null) => HTMLElementTagNameMap[K],
) {
  function scopeList<T>(items: readonly T[], render: (item: T, index: number) => Node) {
    const pageSize = 10;
    if (items.length <= pageSize) {
      const fragment = document.createDocumentFragment();
      items.forEach((item, index) => fragment.append(render(item, index)));
      return fragment;
    }
    const content = el("div");
    const pages = Math.ceil(items.length / pageSize);
    const group = el("div", "authorization-pages"),
      controls = el("div", "authorization-actions");
    const previous = el("button", "mw-btn mw-btn--ghost mw-btn--sm", globalThis.t.text("common.pagination.previous"));
    const next = el("button", "mw-btn mw-btn--ghost mw-btn--sm", globalThis.t.text("common.pagination.next"));
    previous.type = next.type = "button";
    const status = el("span");
    status.setAttribute("role", "status");
    function show(page: number) {
      const start = page * pageSize;
      content.replaceChildren(...items.slice(start, start + pageSize).map((item, i) => render(item, start + i)));
      status.textContent = page + 1 + " / " + pages;
      previous.disabled = page === 0;
      next.disabled = page + 1 === pages;
      previous.onclick = () => show(page - 1);
      next.onclick = () => show(page + 1);
    }
    controls.append(previous, status, next);
    group.append(content, controls);
    show(0);
    return group;
  }
  function targetId(id: string, label: string) {
    const details = el("details");
    details.append(el("summary", "", label), el("code", "", id));
    return details;
  }

  return { scopeList, targetId };
}
