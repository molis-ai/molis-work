import { sceneWord } from "./scenes.js";
import type { SkillTrialCell, SkillTrialConsumer } from "@molis-ai/molis-work-contracts/services/skills";
import { renderAskRow, renderPlaceholderList, renderReplayGrid, renderSaveBar, type ReplayCell } from "@molis-ai/molis-work-design-system/capability-pack";
import { renderTabs, renderToggleGroup } from "@molis-ai/molis-work-design-system/navigation";
import { compareChange, renderDiff } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { icon, renderAlert, renderBadge, renderCheckbox, renderStatusMark } from "@molis-ai/molis-work-plugin-sdk/ui";
import { fieldsMarkup, type SkillWritingLimits } from "./authoring.js";
import { act, button, esc, readText } from "./common.js";
import { consumersOf, placeholdersOf, replayCalls, triedNow, unsaved, type Fields, type Workshop } from "./editor.js";

const COMPARE_WORD = { how: "workbench.skill-improve.compare-how", out: "workbench.skill-improve.compare-out" } as const;

const TAB_WORD = { compare: "workbench.skill-improve.tab-compare", edit: "workbench.skill-improve.tab-edit", try: "workbench.skill-improve.tab-try" } as const;

const CASE_WORD = {
  title: "workbench.skill-improve.case-title",
  task: "workbench.skill-improve.case-task",
  expected: "workbench.skill-improve.case-expected",
  material: "workbench.skill-improve.case-material",
} as const;

// The open form on the 「能力包」 page, scheme B (docs/design/skill-improvement): the form on the left, trying and comparing on the
// right, the save bar under both. Below the workspace's own 860px the two columns become three tabs. The page (writing.ts) holds
// the state; this only draws it.

const DIFF_WORDS = { insert: "workbench.settings-web-service.add", delete: "common.control.delete", same: "workbench.kit.diff-same", reveal: "workbench.kit.diff-reveal", identical: "workbench.kit.diff-identical", coarse: "workbench.kit.diff-coarse", partial: "workbench.kit.diff-partial",
  mismatch: "workbench.kit.diff-mismatch", created: "workbench.kit.diff-created", removed: "workbench.kit.diff-removed", comment_before: "workbench.kit.diff-comment-line", comment_after: "workbench.kit.diff-comment-line" };
const SIDE = { workspace_id: "skill", workspace_name: "", path: "SKILL.md", source_plugin_id: "", content_version: 0 };
/** Two texts compared line by line with the platform's comparison. */
export const diffOf = (before: string, after: string) => `<div class="sk-diff">${renderDiff({ view: compareChange(null, { before: SIDE, after: SIDE }, { before, after }), sides: false, fold_context: 3, labels: DIFF_WORDS,
  primitives: { escape: esc, icon: name => icon(name as Parameters<typeof icon>[0]), text: readText } })}</div>`;
/** A Skill's fields as one text, so a comparison shows every field that changed, the body last. */
export const textOf = (fields: Pick<Fields, "name" | "description" | "body" | "applies_to"> & { when_not_to_use?: string; argument_hint?: string }) =>
  [fields.name, fields.description, fields.when_not_to_use ?? "", fields.applies_to, fields.argument_hint ?? "", "", fields.body].join("\n");

const entryWord = (consumer: SkillTrialConsumer) => sceneWord(consumer);
const sideWord = (w: Workshop, side: SkillTrialCell["side"]) => readText(side === "editing" ? "workbench.skill-improve.col-editing" : w.kind === "copy" ? "workbench.skill-improve.col-source" : "workbench.skill-improve.col-live");

function head(w: Workshop): string {
  const title = w.kind === "new" ? (w.fields.name.trim() || readText("workbench.skill-improve.title-new")) : readText(w.kind === "copy" ? "workbench.skill-improve.title-copy" : "workbench.skill-improve.title-own", { n: w.name });
  const live = w.kind === "new" ? readText("workbench.skill-improve.live-new") : w.kind === "copy" ? readText("workbench.skill-improve.live-copy", { n: w.name }) : readText("workbench.skill-improve.live-own");
  return `<header class="sk-work__head">${button(readText("workbench.kit.all-kits"), { variant: "ghost", icon: "chevron-left", attrs: act("sk-close") })}
    <div class="sk-work__title"><h3 tabindex="-1" id="sk-title">${esc(title)}</h3></div>
    <p class="sk-work__live">${icon("shield")}<span>${esc(live)}</span></p></header>`;
}

function askRow(w: Workshop): string {
  const after = w.changed !== undefined ? renderBadge({ label: readText("workbench.skill-improve.ask-changed", { n: w.changed }), tone: "info" }) + button(readText("workbench.skill-improve.see-change"), { variant: "link", attrs: act("sk-side", "compare") }) : "";
  const failed = w.askFailure ? renderAlert({ title: readText("workbench.skill-improve.ask-failed"), body: w.askFailure, tone: "danger", role: "alert" })
    : w.askAnswer ? renderAlert({ title: readText(w.askAnswer.truncated ? "workbench.skill-improve.revision-truncated" : "workbench.skill-improve.ask-answer-as-is"), body: w.askAnswer.text,
      tone: w.askAnswer.truncated ? "warning" : "info", className: "sk-ask-answer" }) : "";
  return renderAskRow({ id: "sk-ask", label: readText("workbench.skill-improve.ask-label"), placeholder: readText("workbench.skill-improve.ask-placeholder"), value: w.ask, go: button(readText("workbench.skill-improve.ask-go"), { type: "submit", disabled: w.saving }),
    ...(w.asking ? { busy: renderStatusMark({ label: readText("workbench.skill-improve.ask-busy"), tone: "progress", state: "running" }) } : {}), ...(after ? { after } : {}),
    attrs: { "data-sk-ask": true }, inputAttrs: { "data-sk-ask-input": true, readonly: w.saving } }) + failed;
}

function placeholders(w: Workshop, disabled: boolean): string {
  const found = placeholdersOf(w), source = w.kind === "copy" && w.turnOffSource !== undefined ? w.source : undefined;
  const turnOff = source && renderCheckbox({ label: readText("workbench.skill-improve.turn-off-source-named", { n: source.name }), checked: w.turnOffSource, disabled, attrs: { "data-sk-turn-off": true } });
  // A copy with nothing to replace still offers to turn the original off when it is saved.
  if (!found.length) return turnOff ? `<div class="sk-turn-off">${turnOff}</div>` : "";
  const left = found.filter(placeholder => !w.replacements[placeholder]).length;
  return renderPlaceholderList({ id: "sk-ph", title: readText("workbench.skill-improve.placeholders-title"), lead: readText("workbench.skill-improve.placeholders-lead"),
    ...(left ? { badge: renderBadge({ label: readText("workbench.skill-improve.placeholders-left", { n: left }), tone: "neutral" }) } : {}),
    rows: found.map(placeholder => ({ placeholder, label: readText("workbench.skill-improve.placeholder-name", { p: placeholder }), value: w.replacements[placeholder] ?? "", hint: readText("workbench.skill-improve.placeholder-hint"), attrs: { "data-sk-placeholder": placeholder, disabled } })),
    after: turnOff });
}

function editor(w: Workshop, limits: SkillWritingLimits): string {
  const disabled = Boolean(w.asking || w.saving);
  const warning = w.fieldsTruncated ? renderAlert({ title: readText("workbench.skill-improve.answer-truncated"), tone: "warning" }) : "";
  return `<div class="sk-editor" data-au>${askRow(w)}${warning}${placeholders(w, disabled)}${fieldsMarkup(w.fields, w.errors, limits, disabled, w.scope)}</div>`;
}

function verdictMark(cell: SkillTrialCell | undefined): string {
  if (!cell) return renderStatusMark({ label: readText("workbench.skill-improve.verdict-none"), tone: "quiet", state: "idle" });
  if (cell.failed) return renderStatusMark({ label: readText("workbench.skill-improve.verdict-failed"), tone: "attention", icon: "alert" });
  if (cell.verdict === "match") return renderStatusMark({ label: readText("workbench.skill-improve.verdict-match"), tone: "done", state: "done" });
  if (cell.verdict === "differs") return renderStatusMark({ label: readText("workbench.skill-improve.verdict-differs", { n: Math.max(1, cell.differences.length) }), tone: "attention", state: "verify" });
  return renderStatusMark({ label: readText("workbench.skill-improve.verdict-unknown"), tone: "quiet", icon: "question" });
}

function grid(w: Workshop): string {
  const tried = w.trial;
  if (!tried) return "";
  const cells = tried.result.cells, sides = [...(cells.some(cell => cell.side === "live") ? ["live" as const] : []), "editing" as const];
  const consumers = [...new Set(cells.map(cell => cell.consumer))];
  const known = w.cases.find(item => item.case_id === tried.case_id);
  const stale = triedNow(w) ? "" : `<p class="sk-note">${icon("refresh")}<span>${esc(readText("workbench.skill-improve.replay-stale"))}</span></p>`;
  const failedNote = cells.some(cell => cell.failed) ? `<p class="sk-note">${icon("info")}<span>${esc(readText("workbench.skill-improve.cell-failed-note"))}</span></p>` : "";
  const judgeAnswer = tried.result.judge_answer === undefined ? "" : renderAlert({
    title: readText(tried.result.judge_truncated ? "workbench.skill-improve.judge-truncated" : "workbench.skill-improve.verdict-unknown"), body: tried.result.judge_answer,
    tone: tried.result.judge_truncated ? "warning" : "info", className: "sk-ask-answer" });
  const rows = consumers.map(consumer => ({ entry: entryWord(consumer), icon: consumer === "assistant" ? "message" as const : "package" as const, cells: sides.map((side): ReplayCell => {
    const cell = cells.find(item => item.consumer === consumer && item.side === side);
    return { column: sideWord(w, side), verdict: cell?.verdict ?? "none", mark: verdictMark(cell)
      + (cell?.truncated ? renderBadge({ label: readText("workbench.skill-improve.answer-truncated"), tone: "warning" }) : ""), differences: cell?.differences ?? [],
      ...(cell && !cell.failed ? { action: button(readText("workbench.skill-improve.see-result"), { variant: "link", attrs: act("sk-out", `${consumer}:${side}`) }) } : {}) };
  }) }));
  return `<div class="sk-replay" data-sk-replay>${stale}${failedNote}${renderReplayGrid({ label: readText("workbench.skill-improve.replay-of", { c: known?.title ?? readText("workbench.skill-improve.replay-results") }), columns: sides.map(side => sideWord(w, side)), rows })}${judgeAnswer}</div>`;
}

function caseForm(w: Workshop): string {
  const form = w.caseForm!, errors = w.caseErrors;
  const row = (name: "title" | "task" | "material" | "expected", rows: number) => {
    const id = `sk-case-${name}`, error = errors[name];
    const common = `id="${id}" data-sk-case="${name}"${error ? ` aria-invalid="true" aria-describedby="${id}-error"` : ""}`;
    return `<div class="mw-field au-field"><label class="mw-field__label" for="${id}">${esc(readText(CASE_WORD[name]))}</label>${rows ? `<textarea class="mw-textarea" data-slot="textarea" rows="${rows}" ${common}>${esc(form[name] ?? "")}</textarea>`
      : `<input class="mw-input" data-slot="input" type="text" autocomplete="off" value="${esc(form[name] ?? "")}" ${common}>`}${error ? `<p class="mw-field__error" id="${id}-error">${esc(error)}</p>` : ""}</div>`;
  };
  return `<form class="sk-case-form" data-sk-case-form>${row("title", 0)}${row("task", 3)}${row("material", 3)}${row("expected", 5)}
    <div class="au-actions">${button(readText("workbench.skill-improve.case-save"), { variant: "primary", type: "submit" })}${button(readText("common.control.cancel"), { variant: "ghost", attrs: act("sk-case-cancel") })}</div></form>`;
}

function tryPanel(w: Workshop): string {
  const busy = Boolean(w.running || w.saving);
  const cases = w.cases.map(known => {
    const tried = w.trial?.case_id === known.case_id;
    return `<li class="mw-item sk-case">${icon(tried ? "check" : "file")}<div class="sk-case__text"><strong>${esc(known.title)}</strong>${known.local ? `<small>${esc(readText("workbench.skill-improve.case-local"))}</small>` : ""}<small class="sk-case__task">${esc(known.task)}</small></div>
      <span class="mw-item__end">${w.running === known.case_id ? renderStatusMark({ label: readText("workbench.skill-improve.replaying"), tone: "progress", state: "running" })
        : button(readText(tried ? "workbench.skill-improve.replay-again" : "workbench.skill-improve.replay"), { variant: tried ? "ghost" : "primary", icon: "play", attrs: act("sk-run", known.case_id), disabled: busy })}${
        button(readText("workbench.skill-improve.case-edit"), { variant: "ghost", attrs: act("sk-case-edit", known.case_id), disabled: busy })}${button(readText("common.control.delete"), { variant: "ghost", attrs: act("sk-case-remove", known.case_id), disabled: busy })}</span></li>`;
  }).join("");
  const list = cases ? `<ul class="mw-items sk-cases">${cases}</ul>` : `<p class="kit-inline-empty">${esc(readText("workbench.skill-improve.cases-none"))}</p>`;
  const add = w.caseForm ? caseForm(w) : w.cases.length < 5 ? `<div class="au-actions">${button(readText("workbench.skill-improve.case-add"), { icon: "plus", attrs: act("sk-case-add"), disabled: busy })}</div>` : "";
  const failed = w.runFailure ? renderAlert({ title: readText("workbench.skill-improve.replay-failed"), body: w.runFailure, tone: "warning", role: "alert",
    ...(w.runFailureCode === "actions.connection_required" ? { actions: [{ label: readText("workbench.skill-improve.model-settings"), variant: "secondary", size: "sm", attrs: act("sk-models") }] } : {}) }) : "";
  const cost = w.cases.length ? `<p class="sk-note">${icon("info")}<span>${esc(readText("workbench.skill-improve.replay-cost", { n: replayCalls(w) }))}</span></p>` : "";
  return `<div class="sk-try"><p class="sk-lead">${icon("shield")}<span>${esc(readText("workbench.skill-improve.try-lead"))}</span></p>
    <section class="kit-sec"><h4>${esc(readText("workbench.skill-improve.cases"))}</h4>${list}${add}</section>${failed}${cost}${grid(w)}</div>`;
}

function comparePanel(w: Workshop): string {
  const pick = renderToggleGroup({ label: readText("workbench.skill-improve.compare-pick"), items: (["how", "out"] as const).map(value => (
    { value, label: readText(COMPARE_WORD[value]), current: w.compare === value, attrs: act("sk-compare", value) })) });
  if (w.compare === "out") {
    const tried = w.trial, chosen = w.out ?? { consumer: consumersOf(w.fields, w.scope)[0]!, side: "editing" as const };
    const cell = tried?.result.cells.find(item => item.consumer === chosen.consumer && item.side === chosen.side), known = tried && w.cases.find(item => item.case_id === tried.case_id);
    if (!cell || !known) return `<div class="sk-compare">${pick}<p class="sk-note">${icon("info")}<span>${esc(readText("workbench.skill-improve.compare-out-none"))}</span></p></div>`;
    if (cell.failed) return `<div class="sk-compare">${pick}<p class="sk-note">${icon("info")}<span>${esc(readText("workbench.skill-improve.cell-failed-note"))}</span></p></div>`;
    const warning = cell.truncated ? renderAlert({ title: readText("workbench.skill-improve.answer-truncated"), tone: "warning" }) : "";
    return `<div class="sk-compare">${pick}${warning}<p class="sk-what">${esc(readText("workbench.skill-improve.compare-out-what", { who: `${sideWord(w, chosen.side)} · ${entryWord(chosen.consumer)}` }))}</p>${diffOf(cell.output, known.expected)}</div>`;
  }
  if (!w.live) return `<div class="sk-compare">${pick}<p class="sk-note">${icon("info")}<span>${esc(readText("workbench.skill-improve.compare-new"))}</span></p></div>`;
  return `<div class="sk-compare">${pick}<p class="sk-what">${esc(readText(w.kind === "copy" ? "workbench.skill-improve.compare-source-editing" : "workbench.skill-improve.compare-live-editing"))}</p>${
    diffOf(textOf({ ...w.live, when_not_to_use: w.live.when_not_to_use ?? "" }), textOf(w.fields))}</div>`;
}

/** The save bar: its state sentence is updated in place while typing (`statusOf`), the whole bar only when what it offers changes. */
export function statusOf(w: Workshop): { text: string; state?: "saving" } {
  if (w.saving) return { text: readText("workbench.skill-improve.saving"), state: "saving" };
  return { text: readText(unsaved(w) ? "workbench.skill-improve.unsaved" : "workbench.skill-improve.unchanged") };
}

function saveBar(w: Workshop): string {
  const status = statusOf(w), busy = Boolean(w.saving || w.asking || w.running);
  const failed = w.saveFailure ? renderAlert({ title: readText("workbench.skill-improve.save-failed"), body: w.saveFailure, tone: "danger", role: "alert", className: "au-failure", attrs: { tabindex: -1 },
    actions: [{ label: readText("common.control.retry"), variant: "secondary", size: "sm", attrs: act("sk-save") }] }) : "";
  return `<div class="sk-work__bar" data-sk-bar>${failed}${renderSaveBar({ primary: button(readText("workbench.skill-improve.save"), { variant: "primary", icon: "check", attrs: act("sk-save"), disabled: busy }),
    actions: button(readText("common.control.cancel"), { variant: "ghost", attrs: act("sk-close"), disabled: Boolean(w.saving) }), status: status.text, ...(status.state ? { state: status.state } : {}) })}</div>`;
}

/** The side column (trying and comparing), drawn again on its own when a try or a known answer changes. */
export function sideMarkup(w: Workshop): string {
  const side = renderTabs({ label: readText("workbench.skill-improve.side-label"), className: "sk-side-tabs", tabs: (["try", "compare"] as const).map(value => (
    { id: value, label: readText(TAB_WORD[value]), selected: w.side === value, attrs: { id: `sk-side-${value}`, ...act("sk-side", value) } })) });
  return `${side}<div class="sk-panel" role="tabpanel" aria-labelledby="sk-side-${w.side}">${w.side === "try" ? tryPanel(w) : comparePanel(w)}</div>`;
}

export function workshopMarkup(w: Workshop, limits: SkillWritingLimits): string {
  const narrow = renderTabs({ label: readText("workbench.skill-improve.work-label"), className: "sk-narrow-tabs", tabs: (["edit", "try", "compare"] as const).map(value => (
    { id: value, label: readText(TAB_WORD[value]), selected: w.tab === value, attrs: { id: `sk-tab-${value}`, ...act("sk-tab", value) } })) });
  return `<div class="sk-work" data-sk-work data-tab="${w.tab}">${head(w)}${narrow}<div class="sk-work__cols"><div class="sk-col sk-col--edit">${editor(w, limits)}</div>
    <aside class="sk-col sk-col--side" data-sk-side aria-label="${esc(readText("workbench.skill-improve.side-label"))}">${sideMarkup(w)}</aside></div>${saveBar(w)}</div>`;
}
