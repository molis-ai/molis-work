/** Small DOM helpers the Forms page shares. */
export const icon = (id: string) => `<svg aria-hidden=true><use href="#${id}"></use></svg>`;

export function make<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node;
}

export { textCell } from "@molis-ai/molis-work-plugin-sdk/browser";
