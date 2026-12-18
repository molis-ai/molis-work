import { escapeHtml as esc, renderButton, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import { specimen, type CatalogSay } from "./catalog-parts.js";

/** CUI-07/11. Same title, different editions. Only the authorised paragraphs exist in the document. */
export function weeklyReport(say: CatalogSay): string {
  const report = say("workbench.catalog-board.weekly.report"), cost = say("workbench.catalog-board.weekly.expense");
  const editions = [report + " · v2", report + " · v1", cost];
  const issue = say("workbench.catalog-board.weekly.issue");
  const chip = (name: string, source: number) => renderButton({ label: name, variant: "secondary", icon: "file", attrs: {
    "data-weekly-id": source, "aria-label": say("workbench.assistant-source.preview", { name: editions[source]! }),
  } });
  const claim = (text: string, source: number, quote: number) => `<span>${esc(text)}</span><button class="mw-citation" type="button" data-weekly-id="${source}" data-quote="${quote}" aria-label="${esc(say("workbench.assistant-source.preview", { name: editions[source]! }))}">${source + 1}</button>`;
  const sources = [2, 1].map((count, id) => renderButton({ label: editions[id]!, variant: "ghost", attrs: {
    "data-weekly-list": id, "aria-label": say("workbench.assistant-source.jump", { name: editions[id]!, count }),
  } })).join("");
  const original = (id: number, paragraphs: string[]) => `<article data-weekly-original="${id}" hidden>
    <h3>${esc(editions[id]!)}</h3>${paragraphs.map(p => `<p>${esc(p)}</p>`).join("")}</article>`;
  const verified = say("workbench.catalog-board.weekly.verified");
  return specimen(esc(say("workbench.catalog-board.weekly.caption")), `<div data-weekly
      data-loading="${esc(say("workbench.assistant-source.loading"))}" data-open="${esc(say("workbench.assistant-source.open"))}"
      data-close="${esc(say("workbench.assistant-source.close"))}" data-failed="${esc(say("workbench.assistant-source.failed"))}">
    <div class="mw-ws-sheet" data-weekly-main><div class="mw-ws-record">
      <div class="mw-ws-asked"><p>${esc(say("workbench.catalog-board.weekly.ask"))}</p></div>
      <div class="mw-weekly-chips">${chip(report, 0)}${chip(report, 1)}${chip(cost, 2)}</div>
      <details class="mw-weekly-process"><summary><span data-running>${renderStateRing({ state: "running" })}${esc(say("workbench.catalog-board.weekly.current"))}</span><span data-completed hidden>${esc(say("workbench.catalog-board.weekly.done"))}</span></summary>
        <div>${esc(editions[0]!)} · ${esc(verified)}</div><div>${esc(editions[1]!)} · ${esc(verified)}</div>
        <div><span data-unread>${esc(cost)}</span> · <span data-problem>${esc(issue)}</span></div>
      </details>
      <p>${claim(say("workbench.catalog-board.weekly.first"), 0, 1)}</p>
      <p>${claim(say("workbench.catalog-board.weekly.second"), 0, 3)}${claim(say("workbench.catalog-board.weekly.older"), 1, 0)}</p>
      <p>${esc(say("workbench.catalog-board.weekly.missing"))}</p>
      <details class="mw-weekly-sources"><summary>${esc(say("workbench.assistant-source.cited"))}</summary>${sources}
        <div>${esc(say("workbench.assistant-source.attached"))} · ${chip(cost, 2)}</div>
      </details>
      <p data-completed hidden>${esc(say("workbench.catalog-board.weekly.note"))}</p>
    </div></div>
    <aside class="mw-ws-sheet" hidden>
      <header class="mw-ws-head">${renderButton({ label: say("workbench.assistant-source.back"), icon: "back", variant: "ghost" })}</header>
      <div class="mw-ws-record">
        ${original(0, [say("workbench.catalog-board.weekly.before"), say("workbench.catalog-board.weekly.published"), say("workbench.catalog-board.weekly.after"), say("workbench.catalog-board.weekly.activation")])}
        ${original(1, [say("workbench.catalog-board.weekly.all")])}
      </div>
    </aside>
  </div>`);
}

export const WEEKLY_STYLES = `
  [data-weekly] {
    container-type: inline-size; position: relative; display: flex; width: 100%; gap: 12px; height: min(520px, 78dvh);
    > .mw-ws-sheet { flex: 1; }
    > aside { max-width: 340px; }
    [data-weekly-main] > .mw-ws-record { padding-top: 22px; }
    article > p { margin-block: 16px; }
    .mw-weekly-chips { display: flex; flex-wrap: wrap; gap: 6px; justify-content: end; }
    details { color: var(--muted); font-size: 12px; }
    summary { cursor: pointer; min-block-size: 24px; }
    [data-running] svg { width: 20px; height: 20px; margin-inline-end: 6px; vertical-align: middle; }
    .mw-weekly-process summary, [data-problem] { color: var(--tone-attention); }
    details > div { padding: 4px 12px; }
    @media (pointer: coarse) { summary { min-block-size: 44px; align-content: center; } }
    @container (width < 680px) { > aside { position: absolute; inset: 0; max-width: none; } }
  }
`;
