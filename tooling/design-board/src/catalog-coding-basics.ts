// The board's samples for batch 35's Coding A phase (docs/design/coding-daily-basics/README.md): the command chip, the composer's
// pictures and the check line, in the board's own words; nothing is read from a Home.
import { renderCheckLine, renderCommandChip, renderCommandPrompt, renderComposerStrip, t, type ComposerStripItem } from "@molis-ai/molis-work-plugin-sdk/ui";
import { CODING_BASICS_STYLES } from "@molis-ai/molis-work-design-system";
import { composerLabelsIn, type Say } from "./catalog-composer.js";
import { mark, section, specimen } from "./catalog-parts.js";

export const CODING_BASICS_BOARD_STYLES = CODING_BASICS_STYLES + `
  #coding-basics .mw-catalog__specimens { grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr)); align-items: start; }
  #coding-basics .mw-catalog__row { display: grid; gap: 10px; justify-items: start; min-width: 0; }
  #coding-basics .mw-catalog__row > .mw-checks, #coding-basics .mw-catalog__row > .mw-uploads { justify-self: stretch; }
`;

/** A grey picture standing in for a screenshot: the board has no file of its own to show. */
const SAMPLE_PICTURE = "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#e7e5e0"/><rect x="6" y="8" width="22" height="4" rx="2" fill="#a8a29e"/><rect x="6" y="16" width="14" height="3" rx="1.5" fill="#c8c4bd"/><rect x="6" y="26" width="12" height="6" rx="2" fill="#78716c"/></svg>');
const fill = (text: string, values: Readonly<Record<string, string>>) => text.replace(/\{(\w+)\}/gu, (whole, name: string) => values[name] ?? whole);

export function codingBasicsSection(say: Say = t): string {
  const remove = (name: string) => fill(say("workbench.composer.remove-name"), { name });
  const chip = renderCommandChip({ name: "review-pr", source: say("workbench.catalog-coding-basics.command-source"), removeLabel: remove("/review-pr") });
  const prompt = renderCommandPrompt({ label: say("workbench.catalog-coding-basics.command-prompt-label"), text: say("workbench.catalog-coding-basics.command-prompt-text"), open: true });
  const builtin = renderCommandChip({ name: "init", source: say("workbench.catalog-coding-basics.command-builtin"), removeLabel: remove("/init") });
  const labels = composerLabelsIn(say, say("workbench.common.assistant"), say("workbench.composer.add"));
  const picture = (key: string, title: string, extra: Pick<ComposerStripItem, "state"> & Partial<ComposerStripItem>): ComposerStripItem => ({ key, title, thumb: SAMPLE_PICTURE, open: say("workbench.catalog-coding-basics.thumb-open", { name: title }), ...extra });
  const pictures = renderComposerStrip(labels, [
    picture("thumb-1", say("workbench.catalog-coding-basics.thumb-1-name"), { state: "attached", meta: say("workbench.catalog-coding-basics.thumb-1-meta") }),
    picture("thumb-2", say("workbench.catalog-coding-basics.thumb-2-name"), { state: "failed", reason: say("workbench.catalog-coding-basics.thumb-2-reason") }),
    picture("thumb-3", say("workbench.catalog-coding-basics.thumb-3-name"), { state: "reading" }),
  ], fill, { pictures: true, label: say("workbench.catalog-coding-basics.thumbs-label") });
  const clean = renderCheckLine({ label: say("workbench.catalog-coding-basics.checks-label"), facts: [
    { state: "done", text: say("workbench.catalog-coding-basics.checks-no-new-errors"), source: "tsc" },
    { state: "done", text: say("workbench.catalog-coding-basics.checks-formatted", { n: 3 }), source: "gopls" },
  ] });
  const failing = renderCheckLine({ label: say("workbench.catalog-coding-basics.checks-label"), facts: [
    { state: "failed", text: say("workbench.catalog-coding-basics.checks-new-errors", { n: 2 }), source: "tsc" },
    { state: "done", text: say("workbench.catalog-coding-basics.checks-formatted", { n: 1 }), source: "gopls" },
  ], errors: [
    { code: "TS2322", where: say("workbench.catalog-coding-basics.checks-line", { line: 18 }), text: say("workbench.catalog-coding-basics.checks-error-1") },
    { code: "TS2304", where: say("workbench.catalog-coding-basics.checks-line", { line: 31 }), text: say("workbench.catalog-coding-basics.checks-error-2") },
  ] });
  const unchecked = renderCheckLine({ label: say("workbench.catalog-coding-basics.checks-label"), facts: [
    { state: "idle", text: say("workbench.catalog-coding-basics.checks-not-checked") },
    { state: "failed", text: say("workbench.catalog-coding-basics.checks-format-failed"), source: "rustfmt.toml" },
  ] });
  return section("coding-basics", say("workbench.catalog-coding-basics.section-title"), `<div class="mw-catalog__specimens">
    ${mark("command-chip", specimen(say("workbench.catalog-coding-basics.specimen-command"), chip + prompt + builtin))}
    ${mark("composer-pictures", specimen(say("workbench.catalog-coding-basics.specimen-thumbs"), pictures))}
    ${mark("check-line", specimen(say("workbench.catalog-coding-basics.specimen-checks"), clean + failing + unchecked))}
  </div>`);
}
