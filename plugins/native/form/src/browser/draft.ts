import type { InteractionRequest, InteractionRequestResult } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { renderInteractionQuestion } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FormRecord } from "../contract.js";
import type { UiFailureSteps } from "@molis-ai/molis-work-contracts/platform/ui";
import type { FormClientHost, FormFailure, FormRequest } from "./status.js";

const uiText = globalThis.t;

/** What the model answered: either it needs a few things first, or the form with its new questions. */
type DraftAnswer = (InteractionRequestResult | { status: "done"; form: FormRecord }) & { truncated?: true };

interface DraftPorts {
  readonly host: FormClientHost;
  readonly request: FormRequest;
  readonly ask: HTMLElement;
  readonly prompt: HTMLTextAreaElement | HTMLInputElement;
  readonly button: HTMLButtonElement;
  readonly form: () => FormRecord | null;
  readonly available: () => boolean;
  readonly done: (record: FormRecord, prompt: string) => Promise<void>;
  /** The editor's note line, for the draft's own words; `note("", false)` takes back only a note the draft put there. */
  readonly note: (text: string, isError: boolean) => void;
  /** A failure on the same line as the platform shows one, with the next step it names that `steps` can take. */
  readonly failure: (error: unknown, steps?: UiFailureSteps) => void;
  /** Reads the open form again; false when the person kept their unsaved edits instead. */
  readonly reread: () => Promise<boolean>;
}

/**
 * 「AI 生成题目」 in the Forms page (specs/ai-interaction-experience S1): sends the request; when the model first needs to know a
 * few things, draws the shared question card under the prompt and binds it with the shared client the workbench gives
 * every plugin page (`host.interaction`), then sends the answer to go on. The first question takes focus, which brings the card into
 * view, and an earlier try's error is taken back (QA-002). Field problems come back
 * beside their fields, worded by the Host; the person's picks stay in the card, which is inert while a request is out.
 */
export function formDraft({ host, request, ask, prompt, button, form, available, done, note, failure: showFailure, reread }: DraftPorts) {
  type Draft = {
    text: string;
    busy?: boolean;
    asked?: { fingerprint: string; key: string };
    waiting?: { interaction: InteractionRequest; truncated?: true };
    failed?: { readonly error: unknown; readonly interaction: boolean };
    card?: { element: HTMLElement; client: ReturnType<FormClientHost["interaction"]> };
  };
  // A request, its retry key and any unanswered card belong to one form for the lifetime of this page.
  const drafts = new Map<string, Draft>();
  const clearCard = (draft: Draft) => {
    draft.card?.client.destroy();
    delete draft.card;
    delete draft.waiting;
  };
  const hide = () => { ask.replaceChildren(); ask.hidden = true; };
  const busy = () => Boolean(drafts.get(form()?.id ?? "")?.busy);
  const paintBusy = () => {
    ask.inert = busy();
    button.disabled = ask.inert || !available();
  };
  const presentFailure = (id: string, draft: Draft, failure: unknown, interaction: boolean) => {
    const here = () => form()?.id === id;
    const errors = (failure as { details?: { errors?: Record<string, string> } }).details?.errors;
    if (draft.card && errors) { draft.card.client.showErrors(errors, { focus: true }); note("", false); }
    else if (interaction && (failure as FormFailure).code === "actions.configuration_changed") note(uiText.text("form.ai.binding-changed"), true);
    // Only a confirmed reread releases the retry key and the person's answers.
    else showFailure(failure, { check_result: () => {
      void reread().then(read => {
        if (read && here()) { delete draft.asked; delete draft.failed; clearCard(draft); hide(); note("", false); }
      }, (next: unknown) => { if (here()) showFailure(next); });
    } });
  };
  const send = async (extra: Record<string, unknown>) => {
    const record = form();
    if (!record || busy()) return;
    const { id } = record;
    const draft: Draft = drafts.get(id) ?? { text: "" };
    drafts.set(id, draft);
    draft.busy = true;
    delete draft.failed;
    paintBusy();
    const body = { prompt: prompt.value, ...extra }, fingerprint = JSON.stringify(body);
    const here = () => form()?.id === id;
    const title = record.title || uiText.text("form.untitled");
    if (draft.asked?.fingerprint !== fingerprint) draft.asked = { fingerprint, key: crypto.randomUUID() };
    try {
      const payload = await request<DraftAnswer>("POST", "/" + encodeURIComponent(id) + "/draft-questions", body, undefined, draft.asked.key);
      if (drafts.get(id) !== draft) return;
      delete draft.asked;
      delete draft.failed;
      clearCard(draft);
      if (payload.status === "needs_input") {
        draft.waiting = payload;
        if (here()) show(draft);
        else host.showToast?.(uiText.text("form.ai.asks-elsewhere", { title }));
      } else {
        if (here()) { hide(); note("", false); }
        else if (draft.text === body.prompt) drafts.delete(id);
        await done(payload.form, body.prompt);
        if (payload.truncated && here()) note(uiText.text("common.model.answer-truncated"), false);
      }
    } catch (failure) {
      if (isAbort(failure) || drafts.get(id) !== draft) return;
      const interaction = Boolean(extra.interaction);
      draft.failed = { error: failure, interaction };
      if (!here()) { host.showToast?.(uiText.text("form.ai.failed-elsewhere", { title })); return; }
      presentFailure(id, draft, failure, interaction);
    } finally {
      draft.busy = false;
      if (here()) paintBusy();
    }
  };
  const show = (draft: Draft) => {
    hide();
    if (draft.card) { ask.append(draft.card.element); ask.hidden = false; return; }
    if (!draft.waiting) return;
    const { interaction, truncated } = draft.waiting;
    delete draft.waiting;
    if (!interaction.view) { note(uiText.text("form.ai.cannot-draw"), true); return; }
    const template = document.createElement("template"); template.innerHTML = renderInteractionQuestion(interaction.view);
    const card = template.content.firstElementChild;
    if (!(card instanceof HTMLElement)) return;
    ask.append(card); ask.hidden = false;
    note(truncated ? uiText.text("common.model.answer-truncated") : "", false);
    const client = host.interaction(card, { onSubmit: () => {
      if (drafts.get(form()?.id ?? "") === draft && draft.card?.element === card)
        return send({ interaction: { interaction_id: interaction.interaction_id, values: client.read() } });
    } });
    draft.card = { element: card, client };
    requestAnimationFrame(() => { if (drafts.get(form()?.id ?? "")?.card?.element === card) client.focusField("q0"); });
  };
  const suspend = () => {
    const id = form()?.id;
    if (!id) return;
    const draft: Draft = drafts.get(id) ?? { text: "" };
    draft.text = prompt.value;
    if (draft.text || draft.card || draft.waiting || draft.asked || draft.busy || draft.failed) drafts.set(id, draft);
    else drafts.delete(id);
    prompt.value = "";
    hide();
  };
  const resume = () => {
    const id = form()?.id;
    const draft = id ? drafts.get(id) : undefined;
    prompt.value = draft?.text ?? "";
    paintBusy();
    if (!draft || !id) return;
    show(draft);
    if (draft.failed && !draft.busy) presentFailure(id, draft, draft.failed.error, draft.failed.interaction);
  };
  const forget = (id: string) => {
    const draft = drafts.get(id);
    if (draft) clearCard(draft);
    drafts.delete(id);
  };
  return { start: () => send({}), suspend, resume, forget, busy, dispose: () => drafts.forEach(clearCard) };
}
