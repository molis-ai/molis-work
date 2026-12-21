import { composing, createImeGuard, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import { BRIEF_PRESET } from "../template-fields.js";
import {
  handLink, ico, label, readPages, required, settleMotion, targetOf, uid, when,
  type Chain, type InstanceAnswer, type PicksAnswer, type SaveAnswer, type WorkflowsPage,
} from "./page.js";
import {
  debounce, drawList, exampleStations, flushSave, insertAt, loadList, moreList, moreRuns,
  moveTo, openRun, remember, removeAt, retrySave, saveFlow, setMode, settle, showFlow, undo, watchSave,
} from "./flow.js";
import { cancelHand, refreshFlow, resumeRun, selectStep } from "./handoff.js";
import { openGapPicker, showLink } from "./link.js";
import { drawRun } from "./run.js";
import { openStep } from "./step.js";

const uiText = globalThis.t;

/** The dialog the page asks things in (deleting, ending a run, picking where a run starts). `onSubmit` runs on the person's yes. */
function showForm(page: WorkflowsPage, title: string, bodyHtml: string, submitLabel: string, onSubmit: (() => Promise<void>) | null, { tone }: { tone?: "danger" } = {}) {
  const { dlg } = page;
  required(dlg, "[data-wf-dialog-title]").textContent = title;
  required(dlg, "[data-wf-dialog-body]").innerHTML = bodyHtml;
  const submit = required<HTMLButtonElement>(dlg, "[data-wf-dialog-submit]");
  submit.innerHTML = `<span>${esc(submitLabel)}</span>`;
  submit.classList.toggle("mw-btn--danger", tone === "danger"); submit.classList.toggle("mw-btn--primary", tone !== "danger");
  submit.disabled = !onSubmit;
  const error = required(dlg, "[data-wf-dialog-error]"); error.hidden = true; error.textContent = "";
  page.dialogId += 1;
  page.submitForm = onSubmit;
  if (!dlg.open) dlg.showModal();
}

const skeletonPicks = () => '<div class="wf-picks" aria-busy="true">' + [62, 48, 70].map((width) => `<div class="wf-pick wf-pick--skeleton"><span class="mw-skeleton wf-skeleton-dot"></span><span><span class="mw-skeleton" style="width:${width}%"></span><span class="mw-skeleton wf-skeleton-small"></span></span></div>`).join("") + "</div>";

/** Asks where the run starts: one thing the first station holds, or a new one. */
async function startRun(page: WorkflowsPage) {
  const { ui, dlg, formEl } = page;
  const flow = ui.workflow!; flushSave(page); await page.queue;
  if (ui.workflow !== flow || page.edits.get(flow.workflow_id)?.error || flow.stations.length < 2) return;
  const first = flow.stations[0]!.plugin;
  const hint = `<p class="wf-hint">${esc(uiText.text("workflows.run.starts-from", { plugin: label(page, first) }))}</p>`;
  showForm(page, uiText.text("workflows.run.start"), hint + skeletonPicks(), uiText.text("workflows.run.start-run"), null);
  const opening = page.dialogId;
  const current = () => opening === page.dialogId && dlg.open && ui.workflow === flow;
  try {
    // The owner sorts across all upstream pages. Ask it once for the entire picker, while still following any cursor.
    const { items, can_start_blank: canBlank } = await readPages("/stations/" + first + "/items?page_size=" + Number.MAX_SAFE_INTEGER,
      path => page.api<PicksAnswer>(path), { enough: () => !current() });
    const blank = canBlank ? `<label class="mw-check-row wf-pick wf-pick--blank"><input class="mw-radio" type="radio" name="start" value="" ${items.length ? "" : "checked"}><span><strong>${esc(uiText.text("workflows.run.create-new", { plugin: label(page, first) }))}</strong><input class="mw-input" name="blank_title" placeholder="${esc(uiText.text("workflows.run.name"))}"></span></label>` : "";
    const filter = items.length > 6 ? `<label class="wf-pick-filter">${ico("search")}<input class="mw-input" type="search" data-wf-pick-filter placeholder="${esc(uiText.text("workflows.run.filter"))}" aria-label="${esc(uiText.text("workflows.run.filter"))}"></label>` : "";
    const list = items.length ? `<div class="wf-picks" role="radiogroup" aria-label="${esc(uiText.text("workflows.run.pick-first"))}">` + items.map((item, index) => `<label class="mw-check-row wf-pick" data-wf-pick-text="${esc((item.title + " " + item.caption).toLowerCase())}"><input class="mw-radio" type="radio" name="start" value="${esc(item.item_id)}"${index === 0 ? " checked" : ""}><span><strong>${esc(item.title)}</strong><small>${esc([item.caption, when(item.at)].filter(Boolean).join(" · "))}</small></span></label>`).join("") + `<p class="wf-muted wf-picks-none" data-wf-picks-none hidden>${esc(uiText.text("workflows.run.no-match"))}</p></div>`
      : (blank ? "" : `<p class="wf-muted">${esc(uiText.text("workflows.run.nothing-to-start", { plugin: label(page, first) }))}</p>`);
    if (!current()) return;
    const body = required(dlg, "[data-wf-dialog-body]");
    body.innerHTML = hint + filter + blank + list;
    settleMotion(body.querySelector(".wf-picks") || body.lastElementChild);
    page.submitForm = async () => {
      const picked = formEl.querySelector<HTMLInputElement>("input[name=start]:checked");
      if (!current() || !picked || picked.closest("[hidden]")) throw new Error(uiText.text("workflows.run.pick-first"));
      const request = picked.value ? { item_id: picked.value } : { title: formEl.querySelector<HTMLInputElement>("input[name=blank_title]")?.value || "" };
      const started = await page.api<InstanceAnswer>("/" + flow.workflow_id + "/instances", request);
      if (!current()) return;
      dlg.close();
      await showFlow(page, flow.workflow_id, { keepInstance: true });
      await openRun(page, started.instance.instance_id, 0);
    };
    required<HTMLButtonElement>(dlg, "[data-wf-dialog-submit]").disabled = !(items.length || canBlank);
    (body.querySelector<HTMLElement>("[data-wf-pick-filter]") || body.querySelector<HTMLElement>("input[name=start]:checked") || body.querySelector<HTMLElement>("input[name=blank_title]"))?.focus();
  } catch (error) {
    if (!current() || isAbort(error)) return;
    const el = required(dlg, "[data-wf-dialog-error]");
    molisWorkRequest.show(el, error, uiText.text("workflows.error.request"), { retry: () => { if (current()) void startRun(page); } });
    el.hidden = false;
  }
}

/** Narrows the list of things to start from. The picked one stays picked while it shows, otherwise the first that shows. */
function filterPicks(page: WorkflowsPage, query: string) {
  const { dlg } = page;
  const needle = query.trim().toLowerCase();
  let shown = 0, firstShown: HTMLElement | null = null;
  for (const pick of dlg.querySelectorAll<HTMLElement>("[data-wf-pick-text]")) {
    const hit = !needle || pick.dataset.wfPickText!.includes(needle);
    pick.hidden = !hit;
    if (hit) { shown += 1; firstShown = firstShown || pick; }
  }
  const none = dlg.querySelector<HTMLElement>("[data-wf-picks-none]"); if (none) none.hidden = shown > 0;
  const checked = dlg.querySelector<HTMLInputElement>("[data-wf-pick-text] input:checked");
  const holder = checked?.closest<HTMLElement>("[data-wf-pick-text]");
  const radio = (firstShown as HTMLElement | null)?.querySelector<HTMLInputElement>("input");
  if (checked && holder?.hidden) checked.checked = false;
  if (!dlg.querySelector("input[name=start]:checked") && radio) radio.checked = true;
  required<HTMLButtonElement>(dlg, "[data-wf-dialog-submit]").disabled = !dlg.querySelector("input[name=start]:checked");
}

/** Dispatch controls by their `data-wf-*` attributes. */
export function wireClicks(page: WorkflowsPage) {
  const { root, pop, ui, view, dlg } = page;
  root.addEventListener("click", async (event) => {
    const tgt = targetOf(event)?.closest<HTMLElement>("[data-wf-action], [data-wf-open], [data-wf-open-instance], [data-wf-step]");
    if (!tgt || !root.contains(tgt) || pop.contains(tgt)) return;
    const act = tgt.dataset.wfAction;
    try {
      if (tgt.dataset.wfOpen) { if (ui.workflow?.workflow_id !== tgt.dataset.wfOpen || ui.instance) await showFlow(page, tgt.dataset.wfOpen); return; }
      if (tgt.dataset.wfOpenInstance) { await openRun(page, tgt.dataset.wfOpenInstance); return; }
      if (tgt.dataset.wfStep !== undefined && !act) { selectStep(page, Number(tgt.dataset.wfStep)); return; }
      if (act === "new" || act === "example") {
        const example = act === "example";
        const picked = example ? exampleStations(ui.stations) : [];
        const stations = picked.map((info) => ({ station_id: uid(), plugin: info.plugin }));
        const aiLink: Chain["links"][number] = { kind: "ai", title_template: "", body_template: "", instructions: "", preset: BRIEF_PRESET };
        const links = stations.length >= 3 ? [handLink(), aiLink] : stations.length === 2 ? [aiLink] : [];
        const chain: Chain = example ? { stations, links } : { stations: [], links: [] };
        const created = await page.api<SaveAnswer>("", { title: example && stations.length ? uiText.text("workflows.example.title") : "", chain });
        await loadList(page);
        await showFlow(page, created.workflow.workflow_id);
        if (!example) view.querySelector<HTMLInputElement>("[data-wf-title]")?.select();
        return;
      }
      if (act === "back") { page.navId++; ui.workflow = null; ui.instance = null; ui.returnTo = null; remember(page); setMode(page, "list"); drawList(page); return; }
      if (act === "back-to-flow") { const id = ui.instance?.workflow_id; ui.instance = null; if (id) await showFlow(page, id); else setMode(page, "list"); return; }
      if (act === "return-to-run") { const back = ui.returnTo; if (back) await openRun(page, back.instance, back.step); return; }
      if (act === "retry-save") { retrySave(page); return; }
      if (act === "more-flows") { await moreList(page); return; }
      if (act === "more-runs") { await moreRuns(page); return; }
      if (act === "delete") {
        showForm(page, uiText.text("workflows.editor.delete"), `<p>${esc(uiText.text("workflows.dialog.delete-body", { title: ui.workflow!.title || uiText.text("workflows.flow.untitled") }))}</p>`, uiText.text("workflows.dialog.delete"), async () => {
          await page.api("/" + ui.workflow!.workflow_id + "/delete", {}); dlg.close(); ui.workflow = null; ui.returnTo = null; remember(page); setMode(page, "list"); await loadList(page);
        }, { tone: "danger" });
        return;
      }
      if (act === "gap") { openGapPicker(page, Number(tgt.dataset.gap)); return; }
      if (act === "append") { insertAt(page, ui.workflow!.stations.length, tgt.dataset.wfPlugin!); return; }
      if (act === "add-step") {
        if (!ui.workflow!.stations.length) { page.failure(undefined, uiText.text("workflows.step.start-with-picker")); return; }
        await openStep(page, null, () => view.querySelector("[data-wf-action=add-step]")); return;
      }
      if (act === "edit-step") { const index = Number(tgt.dataset.index); await openStep(page, index, () => view.querySelector(`[data-wf-chain] [data-wf-action=edit-step][data-index="${index}"]`)); return; }
      if (act === "remove") { await removeAt(page, Number(tgt.dataset.index)); return; }
      if (act === "move") { moveTo(page, Number(tgt.dataset.from), Number(tgt.dataset.gap), { focus: true }); return; }
      if (act === "link") {
        const index = Number(tgt.dataset.link);
        if (ui.openLink === index && pop.matches(":popover-open")) { pop.hidePopover(); return; }
        showLink(page, index); return;
      }
      if (act === "edit-link") {
        const run = ui.instance!, index = Number(tgt.dataset.link);
        ui.returnTo = { workflow: run.workflow_id, instance: run.instance_id, step: ui.step, title: run.title };
        const opened = await showFlow(page, run.workflow_id);
        if (!opened || ui.workflow !== opened) return;
        showLink(page, index);
        pop.querySelector<HTMLElement>("[data-wf-link-fields] input, [data-wf-link-fields] textarea")?.focus({ preventScroll: true });
        return;
      }
      if (act === "start") { await startRun(page); return; }
      if (act === "dialog-close") { if (!dlg.querySelector("[data-loading]")) dlg.close(); return; }
      if (act === "stop") {
        const run = ui.instance!;
        showForm(page, uiText.text("workflows.dialog.end-title"), `<p>${esc(uiText.text("workflows.dialog.end-body"))}</p>`, uiText.text("workflows.run.end"), async () => {
          const answer = await page.api<InstanceAnswer>("/instances/" + run.instance_id + "/stop", {});
          dlg.close(); ui.instance = answer.instance; ui.handoff = null; drawRun(page); refreshFlow(page);
        });
        return;
      }
      if (act === "continue") { await resumeRun(page, Number(tgt.dataset.index)); return; }
      if (act === "undo-step") {
        const run = ui.instance!;
        const button = tgt as HTMLButtonElement;
        button.disabled = true;
        try { ui.instance = (await page.api<InstanceAnswer>("/instances/" + run.instance_id + "/undo-step", { step: Number(tgt.dataset.index), ...(tgt.dataset.retry ? { retry: true } : {}) })).instance; }
        catch (error) {
          // A refused undo may already have been sent and marked on the run; the notice for that skips this page, so it reads the run itself.
          await openRun(page, run.instance_id, ui.step).catch(() => undefined);
          throw error;
        } finally { button.disabled = false; }
        drawRun(page);
        return;
      }
      if (act === "retry-action") { await resumeRun(page, Number(tgt.dataset.index), undefined, { retry: true }); return; }
      if (act === "retry-station") { await resumeRun(page, Number(tgt.dataset.index), undefined, { station: true }); return; }
      if (act === "handoff-cancel") { cancelHand(page); return; }
    } catch (error) { page.failure(error); }
  }, { signal: page.host.scope.signal });
}

/** Dragging a plugin from the palette into the chain, or a station along it. */
export function wireDrag(page: WorkflowsPage) {
  const { root, view, pop, host } = page;
  const { signal } = host.scope;
  const dropAt = (gap: number | null) => {
    if (page.dropGap === gap) return;
    for (const node of view.querySelectorAll("[data-wf-chain] .is-drop")) node.classList.remove("is-drop");
    page.dropGap = gap;
    if (gap !== null) view.querySelector(`[data-wf-chain] [data-wf-gap="${gap}"]`)?.classList.add("is-drop");
  };
  const gapAt = (event: DragEvent): number | null => {
    const el = targetOf(event);
    const gap = el?.closest<HTMLElement>("[data-wf-gap]");
    if (gap) return Number(gap.dataset.wfGap);
    const station = el?.closest<HTMLElement>("[data-wf-station]");
    if (station) { const box = station.getBoundingClientRect(); const index = Number(station.dataset.wfStation); return event.clientX < box.left + box.width / 2 ? index : index + 1; }
    let best: number | null = null, distance = Infinity;
    for (const node of view.querySelectorAll<HTMLElement>("[data-wf-chain] [data-wf-gap]")) {
      const box = node.getBoundingClientRect(), far = Math.abs(event.clientX - (box.left + box.width / 2));
      if (far < distance) { distance = far; best = Number(node.dataset.wfGap); }
    }
    return best;
  };
  const endDrag = () => {
    page.dragging = null; dropAt(null);
    page.dragFrom?.classList.remove("is-drag-source"); page.dragFrom = null;
    view.querySelector("[data-wf-chain]")?.classList.remove("is-dragging");
    void settle(page);
  };

  root.addEventListener("dragstart", (event) => {
    const el = targetOf(event);
    const chip = el?.closest<HTMLElement>("[data-wf-plugin]"), station = el?.closest<HTMLElement>("[data-wf-station]");
    if (chip) page.dragging = { plugin: chip.dataset.wfPlugin! };
    else if (station) page.dragging = { from: Number(station.dataset.wfStation) };
    else return;
    if (pop.matches(":popover-open")) pop.hidePopover();
    page.dragFrom = chip || station || null;
    event.dataTransfer!.effectAllowed = "move";
    event.dataTransfer!.setData("text/plain", chip ? chip.dataset.wfPlugin! : "station");
    requestAnimationFrame(() => { page.dragFrom?.classList.add("is-drag-source"); view.querySelector("[data-wf-chain]")?.classList.add("is-dragging"); });
  }, { signal });
  root.addEventListener("dragend", endDrag, { signal });
  root.addEventListener("dragover", (event) => {
    const drag = page.dragging;
    if (!drag) return;
    if (!targetOf(event)?.closest("[data-wf-chain]")) { dropAt(null); return; }
    event.preventDefault();
    let gap = gapAt(event);
    if (gap !== null && "from" in drag && (gap === drag.from || gap === drag.from + 1)) gap = null;
    event.dataTransfer!.dropEffect = gap === null ? "none" : "move";
    dropAt(gap);
  }, { signal });
  root.addEventListener("dragleave", (event) => {
    const chain = view.querySelector("[data-wf-chain]");
    if (chain && !chain.contains(event.relatedTarget as Node | null)) dropAt(null);
  }, { signal });
  root.addEventListener("drop", (event) => {
    const drag = page.dragging;
    if (!drag) return;
    event.preventDefault();
    const gap = page.dropGap;
    endDrag();
    if (gap === null) return;
    if ("plugin" in drag) insertAt(page, gap, drag.plugin);
    else moveTo(page, drag.from, gap);
  }, { signal });
}

const manualFields = (form: HTMLFormElement) => ({
  title: (form.elements.namedItem("title") as HTMLInputElement).value,
  body: (form.elements.namedItem("body") as HTMLTextAreaElement).value,
});

/** Typing, keys and the dialog's submit: everything the page does outside the popover and outside plain presses. */
export function wireRoot(page: WorkflowsPage) {
  const { root, pop, ui, view, dlg, formEl, host } = page;
  const { signal } = host.scope;

  let titleComposing = false;
  const ime = createImeGuard();
  ime.bind(root, signal);

  const saveName = (input: HTMLInputElement) => {
    flushSave(page);
    if (!ui.workflow) return;
    const title = input.value.trim();
    if (title !== ui.workflow.title) saveFlow(page, { title });
  };

  root.addEventListener("compositionstart", (event) => {
    const tgt = targetOf(event);
    if (tgt?.closest("[data-wf-title]")) titleComposing = true;
  }, { signal });
  root.addEventListener("compositionend", (event) => {
    const title = targetOf(event)?.closest<HTMLInputElement>("[data-wf-title]");
    if (!title) return;
    titleComposing = false;
    if (ui.workflow) debounce(page, ui.workflow, { title: title.value.trim() }, "title", 600);
  }, { signal });
  root.addEventListener("input", (event) => {
    const el = targetOf(event);
    if (!el || pop.contains(el)) return;
    const title = el.closest<HTMLInputElement>("[data-wf-title]");
    if (title) {
      if (titleComposing || composing(event as InputEvent)) return;
      if (ui.workflow) debounce(page, ui.workflow, { title: title.value.trim() }, "title", 600);
      return;
    }
    const filter = el.closest<HTMLInputElement>("[data-wf-pick-filter]");
    if (filter) { filterPicks(page, filter.value); return; }
    const manual = el.closest<HTMLFormElement>("[data-wf-manual]");
    if (manual && ui.handoff) ui.handoff.draft = manualFields(manual);
  }, { signal });
  root.addEventListener("change", (event) => {
    const input = targetOf(event)?.closest<HTMLInputElement>("[data-wf-title]");
    if (input && !titleComposing) saveName(input);
  }, { signal });
  root.addEventListener("focusin", (event) => {
    const el = targetOf(event);
    if (el?.matches("input[name=blank_title]")) { const radio = el.closest(".wf-pick")?.querySelector<HTMLInputElement>("input[type=radio]"); if (radio) radio.checked = true; }
  }, { signal });
  root.addEventListener("dblclick", (event) => {
    const pick = targetOf(event)?.closest(".wf-pick[data-wf-pick-text]");
    if (pick && dlg.open) formEl.requestSubmit();
  }, { signal });
  root.addEventListener("keydown", (event) => {
    const tgt = targetOf(event);
    if (!tgt || pop.contains(tgt)) return;
    const typing = tgt.matches("input, textarea, select, [contenteditable]");
    if (!typing && root.dataset.wfMode === "workflow" && event.key.toLowerCase() === "z" && (event.metaKey || event.ctrlKey) && !event.shiftKey) {
      if (undo(page)) event.preventDefault();
      return;
    }
    if (tgt.matches("[data-wf-title]")) {
      if (titleComposing || ime.isActive(event)) return;
      const input = tgt as HTMLInputElement;
      if (event.key === "Enter") { event.preventDefault(); input.blur(); }
      if (event.key === "Escape") {
        input.value = ui.workflow?.title ?? input.value; clearTimeout(page.pendingEdits.get("title")?.timer); page.pendingEdits.delete("title");
        // The name went back to what is stored: the save line starts over from what is really waiting (nothing, or a write under way).
        watchSave(page);
        input.blur();
      }
      return;
    }
    if (tgt.matches("[data-wf-pick-filter]") && event.key === "ArrowDown") {
      event.preventDefault();
      dlg.querySelector<HTMLElement>(".wf-pick:not([hidden]) input[type=radio]")?.focus();
      return;
    }
    const manual = tgt.closest<HTMLFormElement>("[data-wf-manual]");
    if (manual) {
      if (ime.isActive(event)) return;
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); manual.requestSubmit(); return; }
      if (event.key === "Escape") { event.preventDefault(); cancelHand(page); return; }
    }
    const station = tgt.matches("[data-wf-station]") ? tgt as HTMLElement : null;
    if (station && ui.workflow) {
      const index = Number(station.dataset.wfStation), count = ui.workflow.stations.length;
      if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && event.altKey) {
        event.preventDefault();
        if (event.key === "ArrowLeft" && index > 0) moveTo(page, index, index - 1, { focus: true });
        if (event.key === "ArrowRight" && index < count - 1) moveTo(page, index, index + 2, { focus: true });
        return;
      }
      if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Home" || event.key === "End") {
        event.preventDefault();
        const next = event.key === "Home" ? 0 : event.key === "End" ? count - 1 : Math.max(0, Math.min(count - 1, index + (event.key === "ArrowRight" ? 1 : -1)));
        view.querySelector<HTMLElement>(`[data-wf-chain] [data-wf-station="${next}"]`)?.focus();
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); void removeAt(page, index, { keyboard: true }); return; }
    }
    const vstep = tgt.closest<HTMLElement>("[data-wf-vchain] [data-wf-step]");
    if (vstep && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const steps = [...view.querySelectorAll<HTMLElement>("[data-wf-vchain] [data-wf-step]")];
      const at = steps.indexOf(vstep);
      const next = event.key === "Home" ? 0 : event.key === "End" ? steps.length - 1 : Math.max(0, Math.min(steps.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)));
      steps.forEach((step, index) => { step.tabIndex = index === next ? 0 : -1; });
      steps[next]!.focus();
    }
  }, { signal });
  root.addEventListener("submit", async (event) => {
    const form = targetOf(event)?.closest<HTMLFormElement>("[data-wf-manual]");
    if (!form) return;
    event.preventDefault();
    await resumeRun(page, ui.handoff!.index, manualFields(form));
  }, { signal });

  dlg.addEventListener("change", () => {
    if (page.submitForm && dlg.querySelector("input[name=start]:checked") && !dlg.querySelector("[data-loading]")) {
      required<HTMLButtonElement>(dlg, "[data-wf-dialog-submit]").disabled = false;
    }
  }, { signal });
  // Esc and Close do not pretend to cancel a submit on its way (VUX-29).
  dlg.addEventListener("cancel", (event) => { if (dlg.querySelector("[data-loading]")) event.preventDefault(); }, { signal });
  formEl.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!page.submitForm) return;
    const submit = required(dlg, "[data-wf-dialog-submit]");
    if (submit.hasAttribute("data-loading")) return;
    submit.setAttribute("data-loading", ""); submit.insertAdjacentHTML("afterbegin", '<span class="mw-spinner" aria-hidden="true"></span>');
    try { await page.submitForm(); } catch (error) {
      if (isAbort(error)) return;
      const el = required(dlg, "[data-wf-dialog-error]");
      const retry = () => formEl.requestSubmit();
      molisWorkRequest.show(el, error, uiText.text("workflows.error.request"), { retry, retry_save: retry });
      el.hidden = false; settleMotion(el);
    }
    finally { submit.removeAttribute("data-loading"); submit.querySelector(".mw-spinner")?.remove(); }
  }, { signal });
}
