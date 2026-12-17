import { escapeHtml, icon, renderButton, renderSlider, renderSwitch, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderComposerStrip, renderSideColumn, renderToggleGroup } from "@molis-ai/molis-work-design-system";
import { composerLabelsIn } from "./catalog-composer.js";
import { section, specimen, type CatalogSay } from "./catalog-parts.js";
import { barCircles, barTools, block, capsule, shelf, toolLabel } from "./catalog-workspace.js";

/**
 * 空间传递 (spatial transfer, batch 128-1): `molisCraft.transfer` on the workbench's own frame, so its feel can be tried and
 * settled before the shell uses it everywhere. Pick where things go, then press a card, a picture, a long row or a chip; the
 * frame's real parts catch it (an open Shelf list, its folded tool, a new tab, the input's materials, the turn circle, the
 * project circle). The feel's numbers are the kernel's own custom properties, set on this section only.
 */
type Words = (say: CatalogSay) => string;
const DESTINATIONS: ReadonlyArray<readonly [string, Words]> = [
  ["shelf", say => say("workbench.catalog-board.tr.to-shelf")],
  ["side", say => say("workbench.catalog-board.tr.to-side")],
  ["input", say => say("workbench.catalog-board.tr.to-input")],
  ["tab", say => say("workbench.catalog-board.tr.to-tab")],
  ["ask", say => say("workbench.catalog-board.tr.to-ask")],
  ["project", say => say("workbench.catalog-board.tr.to-project")],
];
const SOURCES: ReadonlyArray<{ id: string; mark: PluginIconName; title: Words; sub?: Words; picture?: boolean }> = [
  { id: "card", mark: "mail", title: say => say("workbench.catalog-board.tr.src-card"), sub: say => say("workbench.catalog-board.tr.src-card-sub") },
  { id: "picture", mark: "image", title: say => say("workbench.catalog-board.tr.src-picture"), sub: say => say("workbench.catalog-board.tr.src-picture-sub"), picture: true },
  { id: "chip", mark: "flag", title: say => say("workbench.catalog-board.tr.src-chip") },
];

/** The recommended feel (the whole-product design's 128-1 first draft): the kernel's defaults, and what 恢复推荐值 puts back. */
export const TRANSFER_FEEL = { speed: 420, arc: 20, size: 32, catch: 107, slow: 1 } as const;

function source(say: CatalogSay, item: typeof SOURCES[number]): string {
  const words = `<span class="mw-transfer-src__words"><strong>${escapeHtml(item.title(say))}</strong>${item.sub ? `<small>${escapeHtml(item.sub(say))}</small>` : ""}</span>`;
  return `<button type="button" class="mw-transfer-src mw-transfer-src--${item.id}" data-mw-transfer-source data-transfer-from="${item.id}">${
    item.picture ? `<canvas class="mw-transfer-src__picture" width="320" height="200" data-mw-transfer-thumb data-transfer-paint aria-hidden="true"></canvas>` : ""
  }<span class="mw-transfer-src__line"><span class="mw-mark">${icon(item.mark)}</span>${words}</span></button>`;
}

function feel(say: CatalogSay): string {
  const slider = (id: keyof typeof TRANSFER_FEEL, label: string, min: number, max: number, step: number) =>
    `<div class="mw-transfer-feel__row" data-transfer-feel="${id}">${renderSlider({ label, min, max, step, value: TRANSFER_FEEL[id] })}</div>`;
  return `<div class="mw-transfer-feel">
      ${slider("speed", say("workbench.catalog-board.tr.speed"), 240, 800, 20)}
      ${slider("arc", say("workbench.catalog-board.tr.arc"), 0, 50, 2)}
      ${slider("size", say("workbench.catalog-board.tr.size"), 20, 56, 2)}
      ${slider("catch", say("workbench.catalog-board.tr.catch"), 100, 120, 1)}
      ${slider("slow", say("workbench.catalog-board.tr.slow"), 1, 6, 1)}
      <div class="mw-transfer-feel__foot">${renderButton({ label: say("workbench.catalog-board.tr.recommended"), icon: "undo", variant: "ghost", size: "sm", attrs: { "data-transfer-recommended": "" } })}
        ${renderSwitch({ label: say("workbench.catalog-board.tr.still"), attrs: { "data-transfer-still": "" } })}</div>
    </div>`;
}

export function transferSection(say: CatalogSay): string {
  const to = renderToggleGroup({
    label: say("workbench.catalog-board.tr.to"),
    className: "mw-transfer-to",
    items: DESTINATIONS.map(([id, label], index) => ({ value: id, label: label(say), current: index === 0, attrs: { "data-transfer-to": id } })),
  });
  const tab = (label: string, glyph: PluginIconName, on = false) => `<button type="button" class="mw-ws-tab" role="tab" aria-selected="${on}" tabindex="${on ? 0 : -1}">${icon(glyph)}<span>${escapeHtml(label)}</span></button>`;
  const labels = composerLabelsIn(say, say("workbench.common.assistant"), say("workbench.catalog-board.ws.attach"));
  const chip = renderComposerStrip(labels, [{ key: "transfer", title: "", state: "attached" }], (text, values) => Object.entries(values ?? {}).reduce((out, [key, value]) => out.replaceAll(`{${key}}`, String(value)), text));
  const shelfBlock = block(say, "shelf", toolLabel(say, "shelf"), shelf(say));
  const reading = block(say, "reading", say("workbench.catalog-board.tr.reading"), `<p class="mw-transfer-reading" data-transfer-reading></p>`, { attrs: { hidden: true } });
  const page = `<div class="mw-transfer-page">
      <div class="mw-transfer-sources">${SOURCES.map(item => source(say, item)).join("")}</div>
      <button type="button" class="mw-transfer-src mw-transfer-src--row" data-mw-transfer-source data-transfer-from="row"><span class="mw-mark">${icon("list")}</span><span class="mw-transfer-src__words"><strong>${escapeHtml(say("workbench.catalog-board.tr.src-row"))}</strong></span></button>
    </div>`;
  const bench = `<div class="mw-ws-bench mw-transfer-bench" data-ws-bench data-transfer-bench>
      <div class="mw-ws-strip"><div role="tablist" aria-label="${escapeHtml(say("workbench.catalog-board.ws.pages-label"))}" data-transfer-tabs>${tab(say("workbench.catalog-board.tr.page"), "file", true)}${tab(say("workbench.catalog-board.ws.talk-page"), "message")}</div><span class="mw-transfer-all" data-transfer-all hidden></span></div>
      <div class="mw-ws-body"><main class="mw-ws-sheets"><div class="mw-ws-sheet">${page}</div></main>${renderSideColumn({ label: say("workbench.catalog-board.ws.side-title"), blocks: [shelfBlock, reading] })}</div>
      <div class="mw-ws-foot">${barCircles(say)}${capsule(say, { state: "idle" })}${barTools(say, ["shelf"], true)}</div>
      <template data-transfer-chip>${chip}</template>
    </div>`;
  const run = (id: string, label: string, glyph?: PluginIconName) => renderButton({ label, variant: glyph ? "ghost" : "secondary", size: "sm", ...(glyph ? { icon: glyph } : {}), attrs: { "data-transfer-run": id } });
  const controls = `<div class="mw-transfer-controls">
      <section><h3>${escapeHtml(say("workbench.catalog-board.tr.to"))}</h3>${to}</section>
      <section><h3>${escapeHtml(say("workbench.catalog-board.tr.more"))}</h3><div class="mw-transfer-runs">${run("three", say("workbench.catalog-board.tr.three"))}${run("many", say("workbench.catalog-board.tr.many"))}${run("quiet", say("workbench.catalog-board.tr.quiet"))}${run("reset", say("workbench.catalog-board.tr.again"), "undo")}</div></section>
      <section><h3>${escapeHtml(say("workbench.catalog-board.tr.feel"))}</h3>${feel(say)}</section>
    </div>`;
  return section("transfer", say, `<p class="mw-catalog__hint">${escapeHtml(say("workbench.catalog-board.tr.intro"))}</p>
    <div class="mw-catalog__specimens mw-transfer" data-transfer>
      ${specimen(escapeHtml(say("workbench.catalog-board.tr.spec-stage")), `<div class="mw-transfer-lab">${bench}${controls}</div>`)}
      <p class="mw-catalog__hint">${escapeHtml(say("workbench.catalog-board.tr.note"))}</p>
    </div>`);
}

export const TRANSFER_BOARD_STYLES = `
  .mw-transfer { container: lab / inline-size; display: grid; gap: 16px; }
  .mw-transfer .mw-catalog__specimen > .mw-catalog__row { display: block; }
  .mw-transfer-lab { display: grid; grid-template-columns: minmax(0, 1fr) 248px; align-items: start; gap: 28px; width: 100%; }
  .mw-transfer-bench { height: 560px; }
  .mw-transfer-bench .mw-ws-sheet { overflow: auto; }
  .mw-transfer-bench .mw-side-column { width: 248px; }
  .mw-transfer-all { flex: none; display: inline-flex; align-items: center; height: 26px; padding: 0 9px; border-radius: var(--r-control); background: var(--control-fill); color: var(--ink-soft); font-size: 12px; white-space: nowrap; &[hidden] { display: none; } }
  .mw-transfer-page { display: grid; align-content: start; gap: 14px; width: min(100%, 560px); margin: 0 auto; padding: 24px; box-sizing: border-box; }
  .mw-transfer-sources { display: grid; grid-template-columns: repeat(auto-fill, minmax(156px, 1fr)); align-items: start; gap: 12px; }
  .mw-transfer-src {
    display: grid; min-width: 0; margin: 0; padding: 0; overflow: hidden; border: 0; border-radius: var(--r-card); background: var(--paper); color: var(--ink);
    box-shadow: var(--lift-1); font: inherit; text-align: start; cursor: pointer; transition: box-shadow var(--dur-hover) var(--ease-quint);
    &:hover { box-shadow: var(--lift-2); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
    .mw-mark { flex: none; }
  }
  .mw-transfer-src__line { display: flex; align-items: flex-start; gap: 10px; min-width: 0; padding: 12px 14px; }
  .mw-transfer-src__words { display: grid; gap: 2px; min-width: 0; font-size: 13px; line-height: 1.4; > strong { font-weight: 600; } > small { color: var(--muted); font-size: 12px; } }
  .mw-transfer-src__picture { display: block; width: 100%; height: 96px; }
  .mw-transfer-src--chip { justify-self: start; border-radius: var(--r-control); .mw-transfer-src__line { align-items: center; padding: 7px 12px 7px 8px; } }
  .mw-transfer-src--row { display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 0 14px 0 8px; border-radius: var(--r-row); background: var(--control-fill); box-shadow: none; &:hover { background: var(--control-fill-hover); box-shadow: none; } .mw-transfer-src__words > strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; } }
  .mw-transfer-reading { margin: 0; color: var(--ink-soft); font-size: 13px; line-height: 1.6; }
  .mw-transfer-bench .mw-capsule .mw-composer__files { margin: 6px 8px 0; }
  .mw-transfer-controls { display: grid; gap: 26px; > section { display: grid; gap: 10px; } h3 { margin: 0; color: var(--muted); font-size: 12px; font-weight: 500; } }
  .mw-transfer-to.mw-toggle-group { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); width: 100%; > .mw-toggle { white-space: nowrap; } }
  .mw-transfer-runs { display: flex; flex-wrap: wrap; gap: 8px; }
  .mw-transfer-feel { display: grid; gap: 14px; }
  .mw-transfer-feel__row .mw-slider-field__meta output { font-variant-numeric: tabular-nums; }
  .mw-transfer-feel__foot { display: grid; justify-items: start; gap: 10px; margin-inline-start: -10px; }
  @container lab (max-width: 860px) { .mw-transfer-lab { grid-template-columns: minmax(0, 1fr); } .mw-transfer-controls { grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); align-items: start; } }
  @container bench (max-width: 620px) { .mw-transfer-bench { height: 860px; } .mw-transfer-bench .mw-side-column { width: auto; } .mw-transfer-page { padding: 16px; } }
  /* A phone: the circles and the tools take a row of their own above the input, as the product's bar does. */
  @container bench (max-width: 480px) { .mw-transfer-bench .mw-ws-foot { display: flex; flex-wrap: wrap; justify-content: space-between; row-gap: 10px; > .mw-capsule { flex: 1 0 100%; order: 2; } } }
`;
