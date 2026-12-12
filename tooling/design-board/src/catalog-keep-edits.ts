import { skillAlertSpecimens } from "./catalog-skill-packs.js";
// The board's parts for keeping someone's edits when what they were editing changed elsewhere (docs/design/rule-stale-reload/
// README.md「组件板新增」, decided by the user 2026-11-06: plan A, caught in place): buttons inside an alert, the row that keeps what
// you wrote under its field, the dot on a step, and a field's arrival wash. Their rules are KEEP_EDITS_STYLES in the served sheets,
// since the rule editor and Feed's rule page draw them; the board's page loads the settings sheet. Every control is an existing one, and
// the samples edit a neutral team note rather than any one page's records.
import { type MwButtonOptions, renderAlert, renderButton, renderField, renderKept, renderStepDot, renderTextarea } from "@molis-ai/molis-work-plugin-sdk/ui";
import { section, specimen } from "./catalog-parts.js";
import type { Say } from "./catalog-composer.js";

/** The board's own arrangement of the specimens; the parts' rules are KEEP_EDITS_STYLES in the served sheets. The held wash shows its
 * brightest frame, to judge it in both themes. */
export const KEEP_EDITS_BOARD_STYLES = `
  .mw-keep-stack { display: grid; gap: 8px; width: min(100%, 560px); min-width: 0; }
  .mw-keep-stack .functions-steps { flex-wrap: wrap; min-width: 0; padding: 8px 0; border-bottom: 0; }
  [data-keep-wash-hold]::after { animation: none; opacity: 1; }
`;

const LONG_TITLE = "workbench.catalog-keep-edits.note-changed-in-the-fields-you-are-editing";
const LONG_BODY = "workbench.catalog-keep-edits.what-you-wrote-is-still-here-not";
const LONG_ACTION = "workbench.catalog-keep-edits.load-latest-then-decide-per-field";
const SHORT_KEPT = "workbench.catalog-keep-edits.weekly-report-short";
const LATEST_KEPT = "workbench.catalog-keep-edits.weekly-report-latest";
const LONG_KEPT = "workbench.catalog-keep-edits.weekly-report-long";

function alertActionsSection(say: Say): string {
  const load = (): MwButtonOptions => ({ label: say("workbench.catalog-keep-edits.load-latest"), variant: "primary" });
  const keepAsNew = (): MwButtonOptions => ({ label: say("workbench.catalog-keep-edits.save-as-new-note") });
  const stack = (body: string) => `<div class="mw-keep-stack">${body}</div>`;
  const replay = (attr: string, label: string) => renderButton({ label: say(label), variant: "secondary", attrs: { [attr]: "" } });
  return section("alert-actions", say("workbench.catalog-keep-edits.alert-actions"), `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-keep-edits.something-to-deal-with-one-primary-button"), stack(renderAlert({ tone: "warning", title: say("workbench.catalog-keep-edits.note-changed-elsewhere"), body: say("workbench.catalog-keep-edits.not-saved-yet"), actions: [load()] })))}
    ${specimen(say("workbench.catalog-keep-edits.two-ways-out-the-primary-comes-last"), stack(renderAlert({ tone: "warning", title: say("workbench.catalog-keep-edits.note-changed-again"), body: say("workbench.catalog-keep-edits.someone-may-still-be-editing"), actions: [keepAsNew(), load()] })))}
    ${specimen(say("workbench.catalog-keep-edits.a-spinner-only-when-it-is-slow"), stack(renderAlert({ tone: "warning", title: say("workbench.catalog-keep-edits.note-changed-elsewhere"), body: say("workbench.catalog-keep-edits.not-saved-yet"), actions: [{ ...load(), loading: true }] })))}
    ${specimen(say("workbench.catalog-keep-edits.bad-news-said-calmly-with-a-next"), stack(renderAlert({ tone: "warning", title: say("workbench.catalog-keep-edits.couldn-t-load-latest"), body: say("workbench.catalog-keep-edits.connection-seems-down"), actions: [{ label: say("common.appearance.try-again"), variant: "primary" }] })))}
    ${specimen(say("workbench.catalog-keep-edits.only-telling-you-no-primary-button"), stack(renderAlert({ title: say("workbench.catalog-keep-edits.note-just-changed-now-latest"), body: say("workbench.catalog-keep-edits.take-a-look-before-sharing"), actions: [{ label: say("workbench.catalog-keep-edits.see-what-changed") }] })))}
    ${specimen(say("workbench.catalog-keep-edits.done-rises-in-the-tick-settles"), stack(`<div data-keep-rise>${renderAlert({ tone: "success", state: "done", rise: true, title: say("workbench.catalog-keep-edits.latest-loaded"), body: say("workbench.catalog-keep-edits.body-changed-on-both-sides"), actions: [{ label: say("common.control.close") }] })}</div><div class="mw-catalog__row">${replay("data-keep-replay-rise", "workbench.catalog-keep-edits.play-again")}</div>`))}
    ${specimen(say("workbench.catalog-keep-edits.when-a-press-is-blocked-one-small"), stack(`<div data-keep-nudge>${renderAlert({ tone: "warning", title: say("workbench.catalog-keep-edits.note-changed-elsewhere"), body: say("workbench.catalog-keep-edits.not-saved-yet"), attrs: { tabindex: "-1" }, actions: [load()] })}</div><div class="mw-catalog__row">${renderButton({ label: say("workbench.catalog-keep-edits.share-note"), variant: "secondary", attrs: { "data-keep-press": "" } })}</div>`))}
    ${specimen(say("workbench.catalog-keep-edits.most-crowded-a-long-title-long-text"), stack(renderAlert({ tone: "warning", title: say(LONG_TITLE), body: say(LONG_BODY), actions: [{ label: say("workbench.catalog-keep-edits.start-fresh-with-what-i-wrote") }, { label: say("workbench.catalog-keep-edits.load-latest-then-put-back"), variant: "primary" }] })))}
    ${specimen(say("workbench.catalog-keep-edits.most-crowded-a-button-s-words-wrap"), stack(renderAlert({ tone: "warning", title: say("workbench.catalog-keep-edits.note-changed-elsewhere"), body: say("workbench.catalog-keep-edits.not-saved-yet"), actions: [{ label: say("workbench.catalog-keep-edits.save-as-new-note") }, { label: say(LONG_ACTION), variant: "primary", attrs: { "data-keep-long-label": "" } }] })))}
    ${skillAlertSpecimens(say)}
  </div>`);
}

function keptSection(say: Say): string {
  const put = say("workbench.catalog-keep-edits.put-back"), back = say("workbench.catalog-keep-edits.swap-back"), yours = say("workbench.catalog-keep-edits.you-wrote"), latest = say("workbench.catalog-keep-edits.latest-version");
  const putName = say("workbench.catalog-keep-edits.put-back-field", { field: say("workbench.catalog-keep-edits.field-body") }), backName = say("workbench.catalog-keep-edits.swap-back-field", { field: say("workbench.catalog-keep-edits.field-body") });
  const more = () => ({ label: say("workbench.catalog-keep-edits.show-all"), attrs: { "data-keep-more": "", "data-keep-open": say("workbench.catalog-keep-edits.show-all"), "data-keep-close": say("workbench.catalog-keep-edits.show-less") } });
  const field = (value: string) => renderField({ label: say("workbench.catalog-keep-edits.field-body"), control: renderTextarea({ rows: 3, value: say(value), attrs: { "data-keep-field": "" } }) });
  const row = (kept: string, options: { long?: boolean; swapped?: boolean; rise?: boolean; index?: number } = {}) => renderKept({
    who: options.swapped ? latest : yours,
    text: say(kept),
    swapped: options.swapped,
    rise: options.rise,
    index: options.index,
    action: { label: options.swapped ? back : put, attrs: { "data-keep-swap": "", "aria-label": options.swapped ? backName : putName } },
    ...(options.long ? { more: more() } : {}),
    attrs: { "data-keep-labels": JSON.stringify({ yours, latest, put, back, putName, backName }) },
  });
  const swapping = (value: string, kept: string, options: { long?: boolean; swapped?: boolean } = {}) => `<div class="mw-keep-stack" data-keep-pair><div data-keep-box>${field(value)}</div>${row(kept, options)}</div>`;
  const fields = ["workbench.catalog-keep-edits.field-body", "workbench.catalog-keep-edits.field-title", "workbench.catalog-keep-edits.field-tags"];
  return section("kept", say("workbench.catalog-keep-edits.kept-value"), `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-keep-edits.changed-on-both-sides-yours-sits-under"), swapping(LATEST_KEPT, SHORT_KEPT))}
    ${specimen(say("workbench.catalog-keep-edits.once-put-back-the-same-slot-holds"), swapping(SHORT_KEPT, LATEST_KEPT, { swapped: true }))}
    ${specimen(say("workbench.catalog-keep-edits.you-had-cleared-this-field"), `<div class="mw-keep-stack">${field(LATEST_KEPT)}${renderKept({ who: yours, text: "", blankText: say("workbench.catalog-keep-edits.cleared-field"), action: { label: put, attrs: { "aria-label": putName } } })}</div>`)}
    ${specimen(say("workbench.catalog-keep-edits.most-crowded-long-text-folds-to-three"), swapping(LATEST_KEPT, LONG_KEPT, { long: true }))}
    ${specimen(say("workbench.catalog-keep-edits.a-group-one-after-another"), `<div class="mw-keep-stack"><div class="mw-keep-stack" data-keep-group>${[0, 1, 2].map((index) => renderKept({ who: yours, text: say(SHORT_KEPT), rise: true, index, action: { label: put, attrs: { "aria-label": say("workbench.catalog-keep-edits.put-back-field", { field: say(fields[index]!) }) } } })).join("")}</div><div class="mw-catalog__row">${renderButton({ label: say("workbench.catalog-keep-edits.play-again"), variant: "secondary", attrs: { "data-keep-replay-group": "" } })}</div></div>`)}
  </div>`);
}

function stepDotSection(say: Say): string {
  const dot = () => renderStepDot({ label: say("workbench.catalog-keep-edits.step-has-changes") });
  const steps = (names: readonly string[], current: number, dotted: readonly number[]) => `<nav class="functions-steps" aria-label="${say("workbench.catalog-keep-edits.note-steps")}" data-keep-steps>${names.map((name, index) => `<button type="button"${index === current ? ' aria-current="step"' : ""}><span>${index + 1}${dotted.includes(index) ? dot() : ""}</span>${name}</button>`).join("")}</nav>`;
  return section("step-dot", say("workbench.catalog-keep-edits.step-dot"), `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-keep-edits.a-change-on-another-step-the-dot"), `<div class="mw-keep-stack">${steps([say("workbench.catalog-keep-edits.step-title"), say("workbench.catalog-keep-edits.step-body"), say("workbench.catalog-keep-edits.step-share")], 0, [2])}</div>`)}
    ${specimen(say("workbench.catalog-keep-edits.on-two-steps"), `<div class="mw-keep-stack">${steps([say("workbench.catalog-keep-edits.step-title"), say("workbench.catalog-keep-edits.step-body"), say("workbench.catalog-keep-edits.step-share")], 2, [0, 1])}</div>`)}
    ${specimen(say("workbench.catalog-keep-edits.most-crowded-long-step-names"), `<div class="mw-keep-stack">${steps([say("workbench.catalog-keep-edits.first-name-the-note-and-pick-a-folder"), say("workbench.catalog-keep-edits.then-write-the-body-and-add-tags"), say("workbench.catalog-keep-edits.finally-read-it-through-and-share")], 1, [0, 2])}</div>`)}
  </div>`);
}

function fieldWashSection(say: Say): string {
  const field = (value: string) => renderField({ label: say("workbench.catalog-keep-edits.field-body"), control: renderTextarea({ rows: 5, value: say(value) }) });
  return section("field-wash", say("workbench.catalog-keep-edits.field-arrival"), `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-keep-edits.held-at-its-brightest-frame"), `<div class="mw-keep-stack"><div data-craft-new="field" data-keep-wash-hold>${field(LATEST_KEPT)}</div></div>`)}
    ${specimen(say("workbench.catalog-keep-edits.the-real-thing-one-faint-glow"), `<div class="mw-keep-stack"><div data-keep-wash>${field(LONG_KEPT)}</div><div class="mw-catalog__row">${renderButton({ label: say("workbench.catalog-keep-edits.glow-again"), variant: "secondary", attrs: { "data-keep-replay-wash": "" } })}</div></div>`)}
  </div>`);
}

export function keepEditsSections(say: Say): string {
  return alertActionsSection(say) + keptSection(say) + stepDotSection(say) + fieldWashSection(say);
}
