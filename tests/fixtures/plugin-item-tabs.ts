import { browserModule } from "./workbench-browser-module.js";

/** Let the real shell decide which requests reach the tab. */
export function itemTabs(id: string) {
  const selected: string[][] = [], opened: unknown[][] = [];
  const document = Object.assign(new EventTarget(), { title: "", querySelector: () => null });
  document.addEventListener("molis-work:record-selected", event => {
    const { itemId, title } = (event as CustomEvent).detail;
    selected.push([itemId, title]);
  });
  const { frameUi } = browserModule("plugin-frame/parent-shell", { window: {}, document, CustomEvent });
  const host = { openBeside: (...args: unknown[]) => opened.push(args) };
  const deliver = (name: string) => (...args: unknown[]) => frameUi(host, { id }, { type: "ui", name, args }, "", undefined,
    { dataset: {}, closest: () => null }, () => false, {}, { alive: true, visible: true });
  return { selected, opened, document, setTitle: deliver("setTitle"), recordSelected: deliver("recordSelected"), openBeside: deliver("openBeside") };
}
