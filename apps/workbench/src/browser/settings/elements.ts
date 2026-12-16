export type SettingsContainer = HTMLElement | Document;

export function findPage(container: SettingsContainer, selector: string) {
  return "matches" in container && container.matches(selector)
    ? container
    : container.querySelector?.<HTMLElement>(selector);
}

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string | null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}
