import { codeRootFile } from "@molis-ai/molis-work-contracts/services/materials";
import { btn, empty, esc, type Steps } from "./parts.js";
import type { Choices, Selection } from "./state.js";
import type { Taker } from "./types.js";

export function createHandoff(selection: Selection, choices: Choices, { exitButton }: Steps) {
  const { source } = selection;
  /* The person's own folder, when a code root, can go on to one plugin that declares it takes one (ONB-44, batch12-design §7): it becomes the output; only when ticked, one at most. */
  let lastTakers: Taker[] = [];
  function takers() {
    if (Array.isArray(selection.journey?.takers)) lastTakers = selection.journey.takers;
    return lastTakers;
  }
  function codeFolder() {
    const c = source("custom");
    return c && c.selected && c.path && (c.metadata?.files || []).some((f) => codeRootFile(f.path)) ? c.path : "";
  }
  function takeChoice() {
    const folder = codeFolder(),
      name = folder.split("/").filter(Boolean).pop() || folder,
      list = takers();
    if (!folder || !list.length) return "";
    if (!list.some((t) => t.plugin_id === choices.takePicked)) choices.takePicked = "";
    return (
      '<div class="ob-name" role="group">' +
      list
        .map(
          (t) =>
            '<label class="mw-file-row__label"><input type="checkbox" class="mw-check" id="cx-take-' +
            esc(t.plugin_id) +
            '" data-take="' +
            esc(t.plugin_id) +
            '" ' +
            (choices.takePicked === t.plugin_id ? "checked" : "") +
            '><span class="cx-draft-copy"><span class="mw-file-row__name">' +
            globalThis.t.text("workbench.context-onboarding.hand-folder-to", { folder: esc(name), plugin: esc(t.name) }) +
            '</span><small class="cx-draft-meta">' +
            globalThis.t.text("workbench.context-onboarding.hand-folder-to-hint", { plugin: esc(t.name) }) +
            "</small></span></label>",
        )
        .join("") +
      "</div>"
    );
  }
  /* Which plugin drafts and which keeps the documents, only when several declare it (contract-design §2.5): drafting starts while reading, so it is chosen with the sources; documents with the name. */
  function pickOne(list: Taker[], picked: string, attr: string, label: string) {
    if (list.length < 2) return "";
    return (
      '<div class="ob-name" role="radiogroup" aria-label="' +
      esc(label) +
      '"><span class="ob-label">' +
      esc(label) +
      "</span>" +
      list
        .map(
          (t) =>
            '<label class="mw-file-row__label"><input type="radio" class="mw-check" name="cx-' +
            attr +
            '" data-' +
            attr +
            '="' +
            esc(t.plugin_id) +
            '" ' +
            (picked === t.plugin_id ? "checked" : "") +
            '><span class="mw-file-row__name">' +
            esc(t.name) +
            "</span></label>",
        )
        .join("") +
      "</div>"
    );
  }
  function draftsChoice() {
    const list = selection.config.draft_takers || [];
    if (!list.some((t) => t.plugin_id === choices.draftsPicked))
      choices.draftsPicked = list.some((t) => t.plugin_id === selection.journey?.drafts_taker) ? selection.journey!.drafts_taker! : "";
    return pickOne(list, choices.draftsPicked, "drafts-taker", globalThis.t.text("workbench.context-onboarding.drafts-taker"));
  }
  function documentsChoice() {
    const list = selection.config.document_takers || [];
    if (!list.some((t) => t.plugin_id === choices.documentsPicked)) choices.documentsPicked = "";
    return pickOne(list, choices.documentsPicked, "documents-taker", globalThis.t.text("workbench.context-onboarding.documents-taker"));
  }
  /* A handed folder that was not taken, or taken only in part: say so before going on. */
  function takeHeld() {
    const r = selection.journey!.take_result;
    if (r?.not_taken) {
      choices.takeNotice = r.not_taken;
      return true;
    }
    if (r && r.materials < r.of) {
      choices.takeNotice = "partial";
      return true;
    }
    return false;
  }
  function takeNotTaken() {
    const REASON = {
      unavailable: "workbench.context-onboarding.take-not-taken.unavailable",
      moved: "workbench.context-onboarding.take-not-taken.moved",
      refused: "workbench.context-onboarding.take-not-taken.refused",
    };
    const partial = choices.takeNotice === "partial",
      reason = choices.takeNotice && choices.takeNotice !== "partial" ? choices.takeNotice : "unavailable",
      r = selection.journey!.take_result || { materials: 0, of: 0 };
    return {
      kind: "onboard",
      view: "take-not-taken",
      step: "",
      html:
        '<div class="stage-single"><div class="stage-sheet" data-ob-view="take-not-taken"><div class="ob-error-page">' +
        empty({
          icon: partial ? "info" : "circle-alert",
          title: partial
            ? globalThis.t.text("workbench.context-onboarding.take-partial.title", { n: r.materials, total: r.of })
            : globalThis.t.text("workbench.context-onboarding.take-not-taken.title"),
          body: partial ? globalThis.t.text("workbench.context-onboarding.take-partial.body") : globalThis.t.text(REASON[reason]),
          action: btn({
            variant: "primary",
            size: "md",
            label: globalThis.t.text("workbench.context-onboarding.take-not-taken.continue"),
            attrs: { "data-action": "take-continue" },
          }),
        }) +
        "</div></div></div>",
      bar: { start: exitButton(), center: "", end: "" },
    };
  }

  return { codeFolder, takeChoice, draftsChoice, documentsChoice, takeHeld, takeNotTaken };
}
export type Handoff = ReturnType<typeof createHandoff>;
