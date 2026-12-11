// All three permission views receive the original canonical string. The disclosure changes only its visibility.
export function exactParameterView<E extends { textContent: string | null; append(...nodes: E[]): void }>(
  create: (tag: string) => E, input: string, label: string,
): E {
  const pre = create("pre");
  pre.textContent = input;
  if (input.length <= 1000) return pre;
  const details = create("details"), summary = create("summary");
  summary.textContent = label;
  details.append(summary, pre);
  return details;
}

/** Page one level of a permission scope. Renderers get the original index, including on later pages. */
export const AUTHORIZATION_SCOPE_LISTS = String.raw`
  function scopeList(items, render) {
    const pageSize = 10;
    if (items.length <= pageSize) {
      const fragment = document.createDocumentFragment();
      items.forEach((item, index) => fragment.append(render(item, index)));
      return fragment;
    }
    const content = el("div");
    const pages = Math.ceil(items.length / pageSize);
    const group = el("div", "authorization-pages"), controls = el("div", "authorization-actions");
    const previous = el("button", "mw-btn mw-btn--ghost mw-btn--sm", globalThis.t.text("common.pagination.previous"));
    const next = el("button", "mw-btn mw-btn--ghost mw-btn--sm", globalThis.t.text("common.pagination.next"));
    previous.type = next.type = "button";
    const status = el("span"); status.setAttribute("role", "status");
    function show(page) {
      const start = page * pageSize;
      content.replaceChildren(...items.slice(start, start + pageSize).map((item, i) => render(item, start + i)));
      status.textContent = (page + 1) + " / " + pages;
      previous.disabled = page === 0; next.disabled = page + 1 === pages;
      previous.onclick = () => show(page - 1); next.onclick = () => show(page + 1);
    }
    controls.append(previous, status, next); group.append(content, controls); show(0);
    return group;
  }
  function targetId(id, label) {
    const details = el("details");
    details.append(el("summary", "", label), el("code", "", id));
    return details;
  }
`;
