/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { mountReadingIndex } from "@molis-ai/molis-work-plugin-sdk/ui";
import { catalogBrowserSay as say } from "./catalog-say.js";
import { bindReadingChanges, mountTurnIndex, paintReading } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";

/** The reading parts behave here as they do on a page: a change opens under its row, and checking a doubtful step answers in the same place. */
export function wireCatalogReading(): void {
  for (const scroll of document.querySelectorAll<HTMLElement>("[data-index-headings]")) {
    const headings = [...scroll.querySelectorAll<HTMLElement>("h3, h4")];
    const index = mountReadingIndex(scroll, {
      mode: "headings",
      label: say("workbench.catalog-reading.headings"),
      go(at) {
        const target = headings[at]!;
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
        scroll.scrollTop += target.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 16;
      },
    });
    index.update(headings.map(target => ({ target, level: target.tagName === "H3" ? 1 : 2, title: target.textContent! })));
  }
  for (const thread of document.querySelectorAll<HTMLElement>("[data-index-turns]")) {
    mountTurnIndex(thread, {
      label: say("workbench.catalog-reading.turns"), name: n => say("workbench.catalog-reading.turn", { n }),
      round: ":scope > section", prompt: ":scope > strong", reply: ":scope > div",
      go: top => { thread.scrollTop = top; },
    });
  }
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
