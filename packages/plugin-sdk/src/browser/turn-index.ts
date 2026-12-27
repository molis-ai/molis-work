/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

import { mountReadingIndex } from "../ui/reading-index.js";

type TurnIndex = {
  label: string;
  name: (n: number, round: HTMLElement) => string;
  round: string;
  prompt: string;
  reply: string;
  go: (top: number) => void;
};

/** Keep the index outside the log, so a jump never adds content to a conversation or changes its scroll height. */
export function mountTurnIndex(thread: HTMLElement, options: TurnIndex): () => void {
  let rounds: HTMLElement[] = [];
  const index = mountReadingIndex(thread, {
    mode: "turns", label: options.label,
    preview({ target, title }) {
      const prompt = target.querySelector(options.prompt)?.textContent || title;
      // A superseded claim must not reappear as a preview, even after somebody expands the original.
      const reply = target.querySelector(options.reply);
      const lines = reply && !reply.querySelector("[data-reading-original]")
        ? reply.querySelectorAll("p, h1, h2, h3, h4, h5, h6, li:not(:has(p, li))") : [];
      return { prompt, reply: Array.from(lines, line => line.textContent).join(" ") };
    },
    go(at) {
      const round = rounds[at]!;
      if (round.parentElement !== thread) return;
      options.go(thread.scrollTop + round.getBoundingClientRect().top - thread.getBoundingClientRect().top);
      round.tabIndex = -1;
      round.focus({ preventScroll: true });
    },
  });
  const refresh = () => {
    const items = Array.from(thread.querySelectorAll<HTMLElement>(options.round));
    if (items.length === rounds.length && items.every((item, i) => item === rounds[i])) return;
    rounds = items;
    index.update(items.map((target, i) => ({ target, title: options.name(i + 1, target) })));
  };
  const changes = new MutationObserver(refresh);
  changes.observe(thread, { childList: true });
  refresh();
  return () => { changes.disconnect(); index.destroy(); };
}
