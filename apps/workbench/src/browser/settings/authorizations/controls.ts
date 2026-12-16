export const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  copy?: string | null,
  props?: Partial<HTMLElementTagNameMap[K]>,
): HTMLElementTagNameMap[K] =>
  Object.assign(document.createElement(tag), cls ? { className: cls } : {}, copy ? { textContent: copy } : {}, props);
export const button = (label: string, onclick: () => void, variant = "secondary", size = "sm") =>
  el("button", "mw-btn mw-btn--" + variant + (size ? " mw-btn--" + size : ""), label, { type: "button", onclick });
export const muted = (copy: string) => el("p", "mw-settings-section__note", copy);
export const problem = (node: HTMLElement, failure: unknown) => {
  molisWorkRequest.show(node, failure);
  node.hidden = false;
};
