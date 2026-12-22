import type { WorkflowLink, WorkflowLinkKind } from "../model.js";
import { DEFAULT_BODY_TOKEN, tokenLabel, usesBriefPreset, WORKFLOW_PAYLOAD_FIELDS } from "../template-fields.js";
import { listArg, escapeHtml as esc, renderButton, renderCollapsible } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ico, kindHelp, kindName, label, loadRules, readyState, required, ruleKey, settleMotion, type Ready, type WorkflowsPage } from "./page.js";
import { chainOf, saveFlow } from "./flow.js";

const uiText = globalThis.t;

/** The popover hangs under (or above) the node it belongs to and stays inside the window. */
function setPop(page: WorkflowsPage, anchor: Element) {
  const { pop } = page;
  const box = anchor.getBoundingClientRect(), size = pop.getBoundingClientRect();
  const left = Math.max(12, Math.min(window.innerWidth - size.width - 12, box.left + box.width / 2 - size.width / 2));
  const below = box.bottom + 8 + size.height < window.innerHeight - 12;
  pop.style.left = left + "px";
  pop.style.top = (below ? box.bottom + 8 : Math.max(12, box.top - size.height - 8)) + "px";
  pop.dataset.side = below ? "below" : "above";
}

export function placePop(page: WorkflowsPage, anchorOf: () => Element | null) {
  const { pop } = page;
  page.popAt = anchorOf;
  const anchor = anchorOf();
  if (!anchor) return;
  if (!pop.matches(":popover-open")) pop.showPopover();
  setPop(page, anchor);
}

export function fitPop(page: WorkflowsPage) {
  const { pop } = page;
  const box = pop.getBoundingClientRect();
  if (box.bottom > window.innerHeight - 12) pop.style.top = Math.max(12, window.innerHeight - 12 - box.height) + "px";
}

/** Follows the anchor when the page scrolls or resizes; closes when it left the screen. */
export function movePop(page: WorkflowsPage) {
  const { pop } = page;
  if (!pop.matches(":popover-open") || !page.popAt) return;
  const anchor = page.popAt();
  if (!anchor || !anchor.isConnected) { pop.hidePopover(); return; }
  const box = anchor.getBoundingClientRect();
  if (box.bottom < 0 || box.top > window.innerHeight) { pop.hidePopover(); return; }
  setPop(page, anchor);
}

const pillOf = (page: WorkflowsPage, index: number) => () => page.view.querySelector(`[data-wf-chain] [data-wf-action=link][data-link="${index}"]`);
const gapButtonOf = (page: WorkflowsPage, gap: number) => () => page.view.querySelector(`[data-wf-chain] [data-wf-action=gap][data-gap="${gap}"]`);

/** Marks the pill or gap the popover belongs to. */
export function markOpen(page: WorkflowsPage) {
  const { ui, view } = page;
  for (const pill of view.querySelectorAll<HTMLElement>("[data-wf-chain] .wf-link__pill")) {
    const open = Number(pill.dataset.link) === ui.openLink;
    pill.classList.toggle("is-open", open); pill.setAttribute("aria-expanded", String(open));
  }
  for (const gap of view.querySelectorAll<HTMLElement>("[data-wf-chain] [data-wf-gap]")) gap.classList.toggle("is-picking", Number(gap.dataset.wfGap) === ui.openGap);
}

/** The picker at a gap of the chain: the plugins that fit there. */
export function openGapPicker(page: WorkflowsPage, gap: number) {
  const { ui, pop } = page;
  const chain = ui.workflow!;
  const before = chain.stations[gap - 1], after = chain.stations[gap];
  const heading = before && after ? uiText.text("workflows.gap.between-heading", { a: label(page, before), b: label(page, after) }) : before ? uiText.text("workflows.gap.after", { a: label(page, before) }) : after ? uiText.text("workflows.gap.before", { a: label(page, after) }) : uiText.text("workflows.gap.first");
  const others = ui.stations.filter((info) => !info.supported);
  // Past the first station, only stations that take handed-over content fit; the rest can only start a run.
  const fits = (info: { supported: boolean; receives?: boolean }) => info.supported && (gap === 0 || info.receives !== false);
  const firstOnly = ui.stations.filter((info) => info.supported && !fits(info));
  ui.openLink = null; ui.openGap = gap;
  pop.dataset.mode = "gap";
  pop.innerHTML = `<header class="wf-pop__head"><strong>${esc(heading)}</strong></header><div class="wf-pop__list" role="listbox" aria-label="${esc(heading)}">`
    + ui.stations.filter(fits).map((info) => `<button type="button" class="wf-pop__item" role="option" data-wf-action="insert" data-plugin="${esc(info.plugin)}" data-gap="${gap}">`
      + `<span class="wf-station__icon">${ico(info.icon)}</span><span>${esc(info.label)}</span></button>`).join("")
    + "</div>" + (firstOnly.length ? `<p class="wf-hint">${esc(uiText.text("workflows.gap.first-only", { plugins: listArg(firstOnly.map((info) => info.label)) }))}</p>` : "")
    + (others.length ? `<p class="wf-hint" title="${globalThis.format.list(others.map((info) => info.label))}">${esc(uiText.text("workflows.palette.others", { count: others.length }))}</p>` : "");
  markOpen(page);
  placePop(page, gapButtonOf(page, gap));
  pop.querySelector<HTMLElement>(".wf-pop__item")?.focus();
}

/** Outcome-first order (PF-A13): direct pass-through first, then AI organize, explicit user decision, and rule filter. */
const KINDS: readonly WorkflowLinkKind[] = ["function", "ai", "manual", "judgment"];

const field = (name: string, title: string, value: string, rows: number, placeholder: string) => `<label class="mw-field"><span class="mw-field__label">${esc(title)}</span>`
  + (rows === 1 ? `<input class="mw-input" data-wf-link-field="${name}" value="${esc(value)}" placeholder="${esc(placeholder)}">`
    : `<textarea class="mw-textarea" rows="${rows}" data-wf-link-field="${name}" placeholder="${esc(placeholder)}">${esc(value)}</textarea>`) + "</label>";

/** What the link needs from the person, by its kind. */
export function linkView(page: WorkflowsPage, link: WorkflowLink) {
  const { ui } = page;
  if (link.kind === "function") {
    const customized = Boolean(link.title_template.trim() || (link.body_template.trim() && link.body_template.trim() !== DEFAULT_BODY_TOKEN));
    return `<p class="wf-hint">${esc(uiText.text("workflows.rule.direct-summary"))}</p>`
      + renderCollapsible({
        summary: uiText.text("workflows.rule.customize"),
        className: "wf-advanced-template",
        open: customized,
        body: field("title_template", uiText.text("workflows.rule.title"), link.title_template, 1, uiText.text("workflows.rule.title-placeholder", { title: "{title}" }))
          + field("body_template", uiText.text("workflows.rule.body"), link.body_template, 5, uiText.text("workflows.rule.body-placeholder", { source: "{source}", link: "{url}", body: "{body}" }))
          + `<p class="wf-tokens"><span>${esc(uiText.text("workflows.rule.insert"))}</span>` + WORKFLOW_PAYLOAD_FIELDS.map((token) => `<button type="button" class="wf-token" data-wf-token="{${token}}" title="${esc(uiText.text("workflows.rule.insert-into-body"))}">${esc(tokenLabel(token, uiText.text))}</button>`).join("") + "</p>"
          + `<p class="wf-hint">${esc(uiText.text("workflows.rule.title-empty-note"))}</p>`,
      });
  }
  if (link.kind === "ai") {
    const value = usesBriefPreset(link) ? uiText.text("workflows.example.instructions") : link.instructions;
    return field("instructions", uiText.text("workflows.ai.target"), value, 4, uiText.text("workflows.ai.placeholder"))
      + `<p class="wf-hint">${esc(uiText.text("workflows.ai.model-cost-note"))}</p>`;
  }
  if (link.kind === "judgment") {
    if (!ui.judgments) return '<div class="wf-judgment" aria-busy="true"><span class="mw-skeleton" style="width:70%"></span><span class="mw-skeleton wf-skeleton-small"></span></div>';
    const rows = [...ui.judgments];
    if (link.judgment && !rows.some((row) => ruleKey(row.ref) === ruleKey(link.judgment))) rows.unshift({ ref: link.judgment, title: link.judgment.title || link.judgment.capability_id, choices: [], available: false, reason: uiText.text("workflows.judgment.gone") });
    const current = rows.find((row) => ruleKey(row.ref) === ruleKey(link.judgment));
    const picker = rows.length
      ? `<label class="mw-field"><span class="mw-field__label">${esc(uiText.text("workflows.kind.judgment"))}</span><select class="mw-select" data-wf-judgment>`
        + (link.judgment ? "" : `<option value="" selected>${esc(uiText.text("workflows.judgment.choose"))}</option>`)
        + rows.map((row) => `<option value="${esc(ruleKey(row.ref))}"${row === current ? " selected" : ""}>${esc(row.title + (row.available ? "" : " · " + (row.reason || uiText.text("workflows.judgment.unavailable"))))}</option>`).join("") + "</select></label>"
      : `<p class="wf-hint">${esc(uiText.text("workflows.judgment.none"))} <a href="/settings/judgment-rules">${esc(uiText.text("workflows.judgment.write"))}</a></p>`;
    const choices = current ? `<fieldset class="wf-pass"><legend class="mw-field__label">${esc(uiText.text("workflows.judgment.pass-when"))}</legend>`
      + (current.choices.length ? current.choices.map((choice) => `<label class="mw-check-row"><input class="mw-check" type="checkbox" data-wf-pass value="${esc(choice)}"${(link.pass || []).includes(choice) ? " checked" : ""}><span>${esc(choice)}</span></label>`).join("")
        : `<p class="wf-muted">${esc(uiText.text("workflows.judgment.unreadable"))}</p>`) + "</fieldset>" : "";
    return picker + choices + `<p class="wf-hint">${esc(uiText.text("workflows.judgment.note"))}</p>`;
  }
  return `<p class="wf-hint">${esc(uiText.text("workflows.manual.note"))}</p>`;
}

function backFoot(page: WorkflowsPage, ready: Ready) {
  const { ui } = page;
  if (!ui.returnTo) return "";
  return `<footer class="wf-pop__foot"><button class="mw-btn mw-btn--primary" type="button" data-wf-action="return-to-run" data-wf-return-button${ready.ready ? "" : " disabled"}>${ico("arrow")}<span>${esc(uiText.text("workflows.link.return-continue", { title: ui.returnTo.title }))}</span></button></footer>`;
}

function readyRow(ready: Ready) {
  if (ready.ready) return `${ico("check")}<span>${esc(uiText.text("workflows.link.connected"))}</span>`;
  // The settings open for this link and come back to it (specs/draft-and-return §4): the flow is the object, the link the step.
  const fix = ready.needsModel ? `<span class="mw-failure-actions">${renderButton({
    label: uiText.text("workflows.link.open-model-settings"), attrs: { "data-wf-action": "model-settings" },
  })}</span>` : "";
  return `${ico("alert")}<span>${esc(uiText.text("workflows.link.not-connected-reason"))} <span${ready.raw ? ' translate="no"' : ''}>${esc(ready.reason)}</span>${fix}</span>`;
}

/** The popover of one link: its kind, what that kind needs, and whether it can carry content now. */
export function showLink(page: WorkflowsPage, index: number) {
  const { ui, pop } = page;
  const flow = ui.workflow!, link = flow.links[index]!;
  const from = label(page, flow.stations[index]!), to = label(page, flow.stations[index + 1]!);
  const ready = readyState(page, link);
  ui.openLink = index; ui.openGap = null;
  pop.dataset.mode = "link"; pop.dataset.link = String(index);
  pop.innerHTML = `<header class="wf-pop__head"><strong>${esc(from + " → " + to)}</strong><span class="wf-muted">${esc(uiText.text("workflows.link.heading"))}</span></header>`
    + `<div class="mw-toggle-group wf-kinds" role="radiogroup" aria-label="${esc(uiText.text("workflows.link.type"))}">`
    + KINDS.map((kind) => `<button type="button" class="mw-toggle${kind === link.kind ? " is-current" : ""}" role="radio" aria-checked="${kind === link.kind}" data-wf-action="kind" data-kind="${kind}" data-link="${index}">${esc(kindName(kind))}</button>`).join("")
    + `</div><p class="wf-kind-help" data-wf-kind-help>${esc(kindHelp(link.kind))}</p><div class="wf-link-fields" data-wf-link-fields>${linkView(page, link)}</div>`
    + `<p class="wf-readiness" data-ready="${ready.ready}" data-wf-readiness>${readyRow(ready)}</p>${backFoot(page, ready)}`;
  markOpen(page);
  placePop(page, pillOf(page, index));
  pop.querySelector<HTMLElement>('[data-wf-action="kind"][aria-checked="true"]')?.focus({ preventScroll: true });
  if (link.kind === "judgment" && !ui.judgments) void checkRules(page, index);
}

async function checkRules(page: WorkflowsPage, index: number, force?: boolean) {
  const { ui, pop } = page;
  const flow = ui.workflow;
  await loadRules(page, force);
  if (ui.workflow !== flow || pop.dataset.mode !== "link" || Number(pop.dataset.link) !== index) return;
  const fields = pop.querySelector<HTMLElement>("[data-wf-link-fields]");
  const link = ui.workflow!.links[index]!;
  if (fields && link.kind === "judgment") { fields.innerHTML = linkView(page, link); settleMotion(fields); }
  checkReady(page, index);
}

export function switchKind(page: WorkflowsPage, index: number, kind: WorkflowLinkKind, { pointer = false } = {}) {
  const { ui, pop } = page;
  const chain = chainOf(page);
  const current = chain.links[index]!;
  if (current.kind === kind) return;
  const nextBody = kind === "function" && !current.body_template.trim() ? DEFAULT_BODY_TOKEN : current.body_template;
  chain.links[index] = { ...current, kind, body_template: nextBody };
  saveFlow(page, { chain, undoable: true });
  for (const toggle of pop.querySelectorAll<HTMLElement>("[data-wf-action=kind]")) {
    const on = toggle.dataset.kind === kind;
    toggle.classList.toggle("is-current", on); toggle.setAttribute("aria-checked", String(on));
  }
  required(pop, "[data-wf-kind-help]").textContent = kindHelp(kind);
  const fields = required(pop, "[data-wf-link-fields]");
  fields.innerHTML = linkView(page, ui.workflow!.links[index]!);
  settleMotion(fields);
  checkReady(page, index);
  fitPop(page);
  if (kind === "judgment" && !ui.judgments) void checkRules(page, index);
  if (pointer) fields.querySelector<HTMLElement>("input, textarea")?.focus({ preventScroll: true });
}

export function checkReady(page: WorkflowsPage, index: number) {
  const { ui, pop } = page;
  const ready = readyState(page, ui.workflow!.links[index]!);
  const line = pop.querySelector<HTMLElement>("[data-wf-readiness]");
  if (line) { if (line.dataset.ready !== String(ready.ready)) settleMotion(line); line.dataset.ready = String(ready.ready); line.innerHTML = readyRow(ready); }
  const back = pop.querySelector<HTMLButtonElement>("[data-wf-return-button]");
  if (back) back.disabled = !ready.ready;
}
