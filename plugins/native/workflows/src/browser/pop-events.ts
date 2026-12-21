import type { UiReturnOutcome } from "@molis-ai/molis-work-plugin-sdk";
import type { WorkflowLinkKind } from "../model.js";
import { required, ruleKey, settleMotion, targetOf, type PayloadFieldName, type WorkflowsPage } from "./page.js";
import { chainOf, debounce, insertAt, onModelReady, openRun, saveFlow, showFlow } from "./flow.js";
import { checkReady, linkView, markOpen, movePop, showLink, switchKind } from "./link.js";
import { checkStep, drawStep, saveStep, setMap, stepOf } from "./step.js";

/**
 * The way to the model settings from a link that needs a text model, and back to it (specs/draft-and-return §4): the flow is the
 * trip's object and the link its step, so the platform brings the person back to this flow and the page opens that link again
 * and reads again whether it can hand over. Nothing runs on the way back: the person goes on from the link.
 */
function goForModel(page: WorkflowsPage): void {
  const flow = page.ui.workflow, index = page.ui.openLink;
  if (!flow) return;
  const carry = { object: { kind: "workflow", id: flow.workflow_id }, ...(index === null ? {} : { step: "link:" + index }) };
  page.host.returns.go({ kind: "model" }, carry).then(outcome => back(page, outcome), (error: unknown) => page.failure(error));
}

/** A trip this page opened that ended after the page was rebuilt (a reload, the tab reopened): its link opens again. */
export async function cameBack(page: WorkflowsPage): Promise<void> {
  try {
    const outcome = await page.host.returns.arrived();
    if (outcome) await back(page, outcome);
  } catch (error) { page.failure(error); }
}

async function back(page: WorkflowsPage, outcome: UiReturnOutcome): Promise<void> {
  const id = outcome.carry.object?.kind === "workflow" ? outcome.carry.object.id : "";
  const step = /^link:(\d{1,4})$/u.exec(outcome.carry.step ?? "");
  if (!id) return;
  if (page.listReady) await page.listReady;
  if (page.ui.workflow?.workflow_id !== id || page.ui.instance) await showFlow(page, id);
  if (page.ui.workflow?.workflow_id !== id) return;
  await onModelReady(page);
  if (page.ui.openLink !== null) checkReady(page, page.ui.openLink);
  const index = step ? Number(step[1]) : -1;
  if (index >= 0 && index < page.ui.workflow.links.length) showLink(page, index);
}

/** What happens inside the popover: picking, switching a link's kind, filling its fields, mapping an action's inputs. */
export function wirePopover(page: WorkflowsPage) {
  const { pop, ui, root, host } = page;
  const { signal } = host.scope;

  pop.addEventListener("click", (event) => {
    const el = targetOf(event);
    const token = el?.closest<HTMLElement>("[data-wf-token]");
    if (token) {
      const area = pop.querySelector<HTMLTextAreaElement>("[data-wf-link-field=body_template]");
      if (!area) return;
      const start = area.selectionStart ?? area.value.length, end = area.selectionEnd ?? start;
      area.setRangeText(token.dataset.wfToken!, start, end, "end");
      area.focus();
      area.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    const tgt = el?.closest<HTMLElement>("[data-wf-action]");
    if (!tgt) return;
    const act = tgt.dataset.wfAction;
    if (act === "insert") { pop.hidePopover(); insertAt(page, Number(tgt.dataset.gap), tgt.dataset.plugin!, { focus: event.detail === 0 }); return; }
    if (act === "step-save") { saveStep(page); return; }
    if (act === "kind") { switchKind(page, Number(tgt.dataset.link), tgt.dataset.kind as WorkflowLinkKind, { pointer: event.detail > 0 }); return; }
    if (act === "model-settings") { goForModel(page); return; }
    if (act === "return-to-run") {
      const backTo = ui.returnTo; if (!backTo) return;
      pop.hidePopover();
      openRun(page, backTo.instance, backTo.step).catch((error) => page.failure(error));
    }
  }, { signal });

  pop.addEventListener("keydown", (event) => {
    const items = [...pop.querySelectorAll<HTMLElement>(".wf-pop__item")];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (at < 0 || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]!.focus();
  }, { signal });

  pop.addEventListener("toggle", (event) => {
    if ((event as Event & { newState?: string }).newState !== "closed") return;
    const anchor = page.popAt && page.popAt();
    const lostFocus = !document.activeElement || document.activeElement === document.body || pop.contains(document.activeElement);
    ui.openLink = null; ui.openGap = null; page.popAt = null;
    markOpen(page);
    if (lostFocus && anchor) (anchor as HTMLElement).focus({ preventScroll: true });
  }, { signal });

  pop.addEventListener("change", (event) => {
    const el = targetOf(event);
    if (pop.dataset.mode === "step") {
      const draft = ui.stepDraft!;
      const picked = el?.closest<HTMLSelectElement>("[data-wf-step-action]");
      if (picked) {
        const row = (ui.actionSteps || []).find((item) => ruleKey(item.ref) === picked.value);
        if (row) ui.stepDraft = { ref: row.ref, title: row.title, group: row.group, mapping: {} };
        drawStep(page); settleMotion(pop.querySelector("[data-wf-step-fields]"));
        pop.querySelector<HTMLElement>("[data-wf-step-action]")?.focus({ preventScroll: true });
        return;
      }
      const origin = el?.closest<HTMLSelectElement>("[data-wf-map-source]");
      if (origin) {
        const name = origin.dataset.wfMapSource!;
        const field = stepOf(page, draft)?.fields.find((item) => item.name === name);
        const mapping = { ...draft.mapping };
        if (!origin.value) delete mapping[name];
        else if (origin.value === "value") mapping[name] = { value: field?.enum ? field.enum[0] : field?.type === "boolean" ? true : "" };
        else mapping[name] = { from: origin.value.slice(5) as PayloadFieldName };
        ui.stepDraft = { ...draft, mapping };
        drawStep(page);
        const escaped = CSS.escape(name);
        (pop.querySelector<HTMLElement>(`[data-wf-map-value="${escaped}"]`) || pop.querySelector<HTMLElement>(`[data-wf-map-source="${escaped}"]`))?.focus({ preventScroll: true });
        return;
      }
      const value = el?.closest<HTMLSelectElement>("select[data-wf-map-value]");
      if (value) { setMap(page, value); checkStep(page); }
      return;
    }
    const index = Number(pop.dataset.link);
    const flow = ui.workflow!;
    const select = el?.closest<HTMLSelectElement>("[data-wf-judgment]");
    if (select) {
      const row = (ui.judgments || []).find((item) => ruleKey(item.ref) === select.value);
      if (!row) return;
      flow.links[index] = { ...flow.links[index]!, judgment: { ...row.ref, title: row.title }, pass: [] };
      const fields = required(pop, "[data-wf-link-fields]"); fields.innerHTML = linkView(page, flow.links[index]!); settleMotion(fields);
      checkReady(page, index); saveFlow(page, { chain: chainOf(page) });
      return;
    }
    if (el?.closest("[data-wf-pass]")) {
      const pass = [...pop.querySelectorAll<HTMLInputElement>("[data-wf-pass]:checked")].map((box) => box.value);
      flow.links[index] = { ...flow.links[index]!, pass };
      checkReady(page, index); saveFlow(page, { chain: chainOf(page) });
    }
  }, { signal });

  pop.addEventListener("input", (event) => {
    const el = targetOf(event);
    if (pop.dataset.mode === "step") {
      const search = el?.closest<HTMLInputElement>("input[data-wf-step-search]");
      if (search) {
        ui.stepQuery = search.value;
        const caret = search.selectionStart;
        drawStep(page);
        const again = pop.querySelector<HTMLInputElement>("[data-wf-step-search]");
        if (again) { again.focus({ preventScroll: true }); again.setSelectionRange(caret, caret); }
        return;
      }
      const value = el?.closest<HTMLInputElement>("input[data-wf-map-value]");
      if (value) { setMap(page, value); checkStep(page); }
      return;
    }
    const field = el?.closest<HTMLInputElement | HTMLTextAreaElement>("[data-wf-link-field]");
    if (!field) return;
    const index = Number(pop.dataset.link);
    const flow = ui.workflow!;
    const changed = { ...flow.links[index]!, [field.dataset.wfLinkField!]: field.value };
    // An edit, even clearing the field or typing the displayed example verbatim, belongs to the person.
    if (field.dataset.wfLinkField === "instructions") delete changed.preset;
    flow.links[index] = changed;
    checkReady(page, index);
    debounce(page, flow, { chain: chainOf(page) }, "chain", 450);
  }, { signal });

  window.addEventListener("resize", () => movePop(page), { signal });
  root.addEventListener("scroll", () => movePop(page), { capture: true, signal });
}
