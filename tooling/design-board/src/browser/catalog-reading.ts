/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { bindReadingChanges, paintReading } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";

/** The reading parts behave here as they do on a page: a change opens under its row, and checking a doubtful step answers in the same place. */
export function wireCatalogReading(): void {
  const section = document.querySelector<HTMLElement>("#conversation-reading [data-reading-specimens]");
  if (!section) return;
  const changes = section.querySelector<HTMLTemplateElement>("template[data-reading-changes]")!.innerHTML;
  bindReadingChanges(section, { read: async () => changes, words: { loading: "…", failed: String, empty: "" } });
  for (const turn of section.querySelectorAll<HTMLElement>("[data-reading-turn]")) {
    const after = turn.querySelector<HTMLElement>("[data-reading-after]")!, next = [...turn.querySelectorAll<HTMLTemplateElement>("template[data-reading-next]")].map(node => node.innerHTML);
    // The first drawing came with the page; painting the same markup tells the part what the next one differs from.
    paintReading(after, after.innerHTML);
    turn.addEventListener("click", event => {
      if (!(event.target as Element).closest("[data-reading-check]")) return;
      paintReading(after, next[0]!);
      setTimeout(() => paintReading(after, next[1]!), 900);
    });
  }
}
