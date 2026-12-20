import type { SkillScope } from "@molis-ai/molis-work-contracts/services/skills";
import { askingMarkup, draftFromSentence } from "./authoring.js";
import { editorTyping, type EditorTyping } from "./editor-typing.js";
import { editorTurns, type EditorTurns } from "./editor-turns.js";
import { blank, sentFields, type KitFailure, type Workshop } from "./editor.js";
import { readText } from "./common.js";
import { skillScenes } from "./scenes.js";
import { skillActions } from "./skill-actions.js";
import { writingContext, type WritingContext, type WritingPage } from "./writing-context.js";
import { workshopMarkup } from "./workshop.js";

export type { WritingFocus } from "./writing-context.js";

// What the person does with a Skill on the 「能力包」 page (decision 70: saving takes effect): open the form (a new Skill, a change, a
// copy), write in it, ask the assistant to change it, keep known answers and try them, compare, and save
// it. The page (page.ts) keeps the view and draws; this routes the page's actions and events to the parts that keep the form's
// turns (editor-typing.ts, editor-turns.ts, skill-actions.ts).

const FOCUS: Record<string, string> = {
  "au-error": '[aria-invalid="true"]', "au-failure": ".au-failure", "sk-title": "#sk-title", "sk-ask": "[data-sk-ask-input]", "sk-replay": "[data-sk-replay] .mw-replay-grid",
  "sk-case": "[data-sk-case-form] [aria-invalid='true'], [data-sk-case-form] input", "sk-side": ".sk-side-tabs .is-active", "sk-tab": ".sk-narrow-tabs .is-active",
};
/** Where the focus goes after a draw the editor asked for. */
function focusIn(body: HTMLElement, where?: string): void {
  if (!where?.startsWith("au") && !where?.startsWith("sk-")) return;
  const target = FOCUS[where] ?? (where === "au-applies" || where === "au-scope" ? `[data-kit-act="${where}"][aria-pressed="true"]` : "[data-au-field]");
  const found = body.querySelector<HTMLElement>(target);
  if (where === "sk-replay") found?.setAttribute("tabindex", "-1");
  (found ?? body.querySelector<HTMLElement>("#sk-title, #au-title"))?.focus();
}

/** Typing, choices and forms inside the sentence before a new Skill and inside the open form. */
function listen(c: WritingContext, edit: EditorTyping, turns: EditorTurns): void {
  const { root, view, fail } = c;
  root.addEventListener("input", event => {
    const target = event.target as HTMLInputElement | HTMLTextAreaElement, w = view.workshop;
    if (view.asking && target.dataset?.auField === "intent") {
      view.asking.intent = target.value;
      const go = root.querySelector<HTMLButtonElement>('[data-kit-act="au-draft"]');
      if (go) go.disabled = !view.asking.intent.trim();
      return;
    }
    if (!w) return;
    if (target.dataset?.auField) {
      if (!(event as InputEvent).isComposing) edit.typedField(w, target);
    } else if (target.dataset?.skPlaceholder) {
      if (!(event as InputEvent).isComposing) edit.typedPlaceholder(w, target as HTMLInputElement);
    } else if (target.dataset?.skAskInput !== undefined) {
      w.ask = target.value;
    } else if (target.dataset?.skCase && w.caseForm) {
      w.caseForm[target.dataset.skCase as "title"] = target.value;
    }
  });
  root.addEventListener("compositionend", event => {
    const target = event.target as HTMLInputElement | HTMLTextAreaElement;
    const w = view.workshop;
    if (!w) return;
    if (target.dataset?.auField) edit.typedField(w, target);
    else if (target.dataset?.skPlaceholder) edit.typedPlaceholder(w, target as HTMLInputElement);
  });
  root.addEventListener("change", event => {
    const target = event.target as HTMLInputElement;
    if (view.workshop && target.dataset?.skTurnOff !== undefined) view.workshop.turnOffSource = target.checked;
  });
  root.addEventListener("submit", event => {
    const form = event.target as HTMLElement;
    if (!form.matches("[data-au], [data-sk-ask], [data-sk-case-form]")) return;
    event.preventDefault();
    const w = view.workshop;
    if (!w) return;
    if (form.matches("[data-sk-ask]") && !form.hasAttribute("data-busy")) { root.querySelector<HTMLElement>("[data-sk-ask-input]")?.focus(); void turns.ask(w).catch(cause => fail(cause)); }
    if (form.matches("[data-sk-case-form]")) void turns.saveCase(w).catch(cause => fail(cause));
  });
}

const hasText = (value?: string) => Boolean(value?.trim());
const caseFormDirty = (w: Workshop) =>
  Boolean(w.caseForm && (hasText(w.caseForm.title) || hasText(w.caseForm.task) || hasText(w.caseForm.expected) || hasText(w.caseForm.material)));
const workshopDirty = (w: Workshop) =>
  JSON.stringify(sentFields(w.opened)) !== JSON.stringify(sentFields(w.fields))
  || hasText(w.ask)
  || Object.keys(w.replacements).length > 0
  || w.cases.some(item => item.local)
  || caseFormDirty(w);
const confirmDiscard = (): Promise<boolean> =>
  globalThis.molisWorkPageConfirm({
    title: readText("workbench.skill-improve.discard-title"),
    body: readText("workbench.skill-improve.discard-body"),
    confirmLabel: readText("workbench.skill-improve.discard-confirm"),
    tone: "danger",
  });

export function skillWriting(page: WritingPage) {
  const c = writingContext(page), { project, view, draw } = c;
  const edit = editorTyping(c), turns = editorTurns(c, workshopDirty, confirmDiscard), skill = skillActions(c, edit);
  listen(c, edit, turns);

  /** The sentence before a new Skill: draft from it, write it oneself, or leave it. */
  async function fromSentence(name: string, value: string | undefined): Promise<void> {
    const asking = view.asking!;
    if (name === "au-drop") {
      if (asking.busy) return;
      if (hasText(asking.intent) && !await confirmDiscard()) return;
      if (view.asking === asking) { view.asking = undefined; return draw("detail"); }
      return;
    }
    if (name === "au-scope") { asking.scope = value as SkillScope; return draw("au-scope"); }
    if (name === "au-self") return edit.opened({ scope: asking.scope, kind: "new", fields: blank(), name: "" });
    if (name !== "au-draft" || asking.busy) return;
    asking.busy = true; asking.failure = undefined; draw();
    try {
      const fields = await draftFromSentence(project, asking.intent);
      if (asking.scope === "home" && fields.applies_to !== "assistant" && fields.applies_to !== "both"
        && !skillScenes("home").some(row => row.scene === fields.applies_to)) {
        fields.applies_to = "assistant";
      }
      if (view.asking === asking) edit.opened({ scope: asking.scope, kind: "new", fields, truncated: fields.truncated, name: "" });
    }
    catch (cause) { asking.busy = false; asking.failure = { cause }; if (view.asking === asking) draw("au-failure"); }
  }

  /** One of the page's actions that is the editor's; others are left to the page. */
  async function run(name: string, value: string | undefined, origin: HTMLElement): Promise<void> {
    if (await skill.start(name, value, origin)) return;
    if (view.asking && name.startsWith("au-")) return fromSentence(name, value);
    if (view.workshop) return turns.run(view.workshop, name, value);
  }

  /** Before any other action of the page: ask before discarding a dirty skill sentence or unsaved workshop draft. */
  function leaving(name: string): true | Promise<boolean> {
    if (name.startsWith("au-") || name.startsWith("sk-") || name.startsWith("skill-")) return true;
    const asking = view.asking, workshop = view.workshop;
    const leaveAsking = Boolean(asking && !asking.busy);
    const leaveWorkshop = Boolean(workshop && !workshop.saving);
    if (!leaveAsking && !leaveWorkshop) return true;
    const dirty = (leaveAsking && hasText(asking!.intent)) || (leaveWorkshop && workshopDirty(workshop!));
    const clear = () => {
      if (leaveAsking && view.asking === asking && !asking!.busy) view.asking = undefined;
      if (leaveWorkshop && view.workshop === workshop && !workshop!.saving) view.workshop = undefined;
    };
    if (!dirty) { clear(); return true; }
    return confirmDiscard().then(ok => {
      if (!ok) return false;
      clear();
      return true;
    });
  }

  return {
    run, leaving, decorate: skill.decorate,
    focus(body: HTMLElement, where?: string) {
      // The form is redrawn from the draft. Mount the diagnostic and its action before restoring focus.
      const alert = (selector: string, failure?: KitFailure) => {
        const box = failure && body.querySelector(selector);
        if (!box) return;
        const words = document.createElement("p");
        box.append(words);
        molisWorkRequest.show(words, failure.cause, globalThis.t.text("workbench.kit.host-did-not-respond"));
      };
      const w = view.workshop;
      alert(".au-failure", w ? w.saveFailure : view.asking?.failure);
      if (w) {
        alert(".sk-ask-failure", w.askFailure);
        alert(".sk-run-failure", w.runFailure);
        for (const [field, problem] of Object.entries(w.errors)) {
          if (typeof problem !== "object") continue;
          const line = body.querySelector('[data-au-error="' + field + '"]');
          if (line) molisWorkRequest.show(line, problem.cause, globalThis.t.text("workbench.skill-improve.save-failed"));
        }
        const title = w.caseErrors.title;
        const line = body.querySelector("#sk-case-title-error");
        if (line && typeof title === "object") molisWorkRequest.show(line, title.cause, globalThis.t.text("workbench.skill-improve.save-failed"));
      }
      focusIn(body, where);
    },
    asking: () => view.asking && askingMarkup(view.asking, Boolean(project)),
    workshop: () => view.workshop && workshopMarkup(view.workshop),
  };
}
