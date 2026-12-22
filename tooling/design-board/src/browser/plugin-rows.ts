import { t as uiText, escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shelfBoardSpecimens } from "@molis-ai/molis-work-module-shelf/board-specimens";
import { codingBoardSpecimens } from "@molis-ai/molis-work-plugin-coding/board-specimens";
import { diffBoardSpecimens } from "@molis-ai/molis-work-plugin-diff/board-specimens";
import type { DEV_BOARD_PLUGINS } from "../catalog-examples.js";

type Fixture = keyof typeof DEV_BOARD_PLUGINS;
const examples = { shelf: shelfBoardSpecimens, coding: codingBoardSpecimens, diff: diffBoardSpecimens } satisfies Record<Fixture, unknown>;
const { sample, plugins, sampleLabel }: {
  sampleLabel: string;
  sample: "zh" | "en" | "mixed";
  plugins: { key: Fixture; id: string; name: string }[];
} = JSON.parse(document.querySelector("#mw-cond-data")!.textContent!);

// These three fixed fixtures draw with the same primitives and word packs as the real pages, without opening any project.
const ports = {
  escape: escapeHtml, text: uiText.text, icon: (name: string) => icon(name as Parameters<typeof icon>[0]),
  formatDate: (value: string) => value.slice(0, 10), sample,
};
document.querySelector("[data-board-plugin-rows] .mw-cond-plugins")!.innerHTML = plugins.flatMap(({ key, id, name }) =>
  examples[key](ports).map(one => `<figure class="mw-cond-plugin" data-board-plugin="${escapeHtml(id)}" data-board-specimen="${escapeHtml(one.id)}" data-place="${one.place}">
    <figcaption><strong>${escapeHtml(name)}</strong><span>${escapeHtml(one.title)}</span><span class="mw-cond-tag">${escapeHtml(sampleLabel)}</span></figcaption>
    <div class="mw-cond-plugin__body">${one.html}</div>
  </figure>`)).join("");
