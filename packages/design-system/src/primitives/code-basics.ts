// The parts for batch 35's Coding A phase: decided in docs/design/coding-daily-basics/README.md (all four blocks A, user
// 2026-11-04). Markup builders live in `@molis-ai/molis-work-plugin-sdk/ui` so Coding and the board draw one source; the rules are
// here, on tokens only. The composer's pictures are the attachment strip's picture layout (`COMPOSER_PICTURES_STYLES`), which the
// composer's own sheet carries (`COMPOSER_STYLES`). The component board's samples are in `src/board/catalog-coding-basics.ts`.
import { renderCheckLine, renderCommandChip, renderCommandPrompt } from "@molis-ai/molis-work-plugin-sdk/ui";

export { renderCheckLine, renderCommandChip, renderCommandPrompt };
export type { MwCheckError, MwCheckFact, MwCommandChipOptions } from "@molis-ai/molis-work-plugin-sdk/ui";

/** Shared by command pages and the workbench's folder chip. */
export const COMPOSER_CHIP_STYLES = `
  .mw-cmdchip { display: inline-flex; align-items: center; gap: 8px; max-width: 100%; min-width: 0; padding-inline-start: 10px; border-radius: var(--r-tag); background: var(--accent-soft); animation: craft-rise var(--dur-move) var(--ease-quint) both; }
  .mw-cmdchip__name { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--weight-control) 12px/1 var(--font-mono); color: var(--accent); }
  .mw-cmdchip__name svg { width: 12px; height: 12px; flex: none; }
  .mw-cmdchip__source { flex: none; font-size: 11px; color: var(--muted); }
  @media (prefers-reduced-motion: reduce) { .mw-cmdchip { animation: none; } }
`;

// (1) Command chip: the command above the words on --accent-soft, its source quiet beside it; the prompt it sends is the platform
// disclosure, placed by the page. (2) Check line: under the review card's title, one line of status marks each with its source,
// one row per error under it; filled unless everything is done, so 没查 never looks like 没有错误. On a narrow card only a done
// fact's source gives way, never the file that explains a failure.
export const CODING_BASICS_STYLES = `${COMPOSER_CHIP_STYLES}
  .mw-cmdprompt { max-width: 100%; min-width: 0; font-size: 12px; color: var(--ink-soft); }
  .mw-cmdprompt > pre { margin: 4px 0 0; max-height: 160px; overflow: auto; padding: 8px 10px; border-radius: var(--r-row); background: var(--surface-soft); font: 12px/1.55 var(--font-mono); white-space: pre-wrap; overflow-wrap: anywhere; }
  .mw-checks { display: grid; min-width: 0; background: var(--surface-soft); box-shadow: inset 0 1px 0 var(--line); }
  .mw-checks.is-quiet { background: transparent; }
  .mw-checks__line { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; padding: 8px 16px; min-width: 0; font-size: 12px; }
  .mw-checks__fact { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
  .mw-checks__fact { flex-wrap: wrap; }
  .mw-checks__fact > small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; color: var(--faint); }
  .mw-checks__fact:not(.is-done) > small { white-space: normal; overflow-wrap: anywhere; }
  .mw-checks .mw-status { white-space: normal; line-height: 1.35; padding-block: 2px; }
  .mw-checks .mw-status > span { overflow: visible; text-overflow: clip; }
  .mw-checks__errors { display: grid; gap: 4px; margin: 0; padding: 0 16px 8px; list-style: none; font-size: 12px; }
  .mw-checks__errors > li { display: flex; align-items: baseline; gap: 6px; min-width: 0; color: var(--red); }
  .mw-checks__errors > li > svg { width: 12px; height: 12px; flex: none; align-self: center; }
  .mw-checks__errors b { flex: none; font: var(--weight-control) 12px var(--font-mono); }
  .mw-checks__errors span { min-width: 0; color: var(--ink-soft); overflow-wrap: anywhere; }
  @media (max-width: 760px) { .mw-checks__fact.is-done > small { display: none; } }
  .assistant-code pre { tab-size: var(--code-tab, 4); }
`;
