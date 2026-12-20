import type { InteractionRequest, InteractionRequestResult } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { renderInteractionQuestion } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FormRecord } from "../contract.js";
import type { UiFailureSteps } from "@molis-ai/molis-work-contracts/platform/ui";
import type { FormClientHost, FormFailure, FormRequest, Translate } from "./types.js";

const uiText = globalThis.t;

/** What the model answered: either it needs a few things first, or the form with its new questions. */
type DraftAnswer = (InteractionRequestResult | { status: "done"; form: FormRecord }) & { truncated?: true };

interface DraftPorts {
  readonly host: FormClientHost;
  readonly request: FormRequest;
  readonly readText: Translate;
  readonly ask: HTMLElement;
  readonly prompt: HTMLTextAreaElement | HTMLInputElement;
  readonly button: HTMLButtonElement;
  readonly form: () => FormRecord | null;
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
export function formDraft({ host, request, ask, prompt, button, form, done, note, failure: showFailure, reread }: DraftPorts) {
  let bound: ReturnType<NonNullable<FormClientHost["interaction"]>> | null = null;
  // The person can leave the form while the model writes. Questions it asks first then wait for them to come back to that form.
  let waiting: { readonly id: string; readonly interaction: InteractionRequest } | null = null;
  // The same ask sent again (the same form, words and answers) is the same request: one key until questions come back, never twice.
  let asked: { readonly fingerprint: string; readonly key: string } | null = null;
  const close = () => { if (bound) bound.destroy(); bound = null; ask.replaceChildren(); ask.hidden = true; };
  const send = async (extra: Record<string, unknown>) => {
    const record = form();
    if (!record) return;
    button.disabled = ask.inert = true;
    const body = { prompt: prompt.value, ...extra }, fingerprint = JSON.stringify([record.id, body]);
    const here = () => form()?.id === record.id;
    const tell = (key: string) => host.showToast?.(uiText.text(key, { title: record.title || uiText.text("form.untitled") }));
    if (asked?.fingerprint !== fingerprint) asked = { fingerprint, key: crypto.randomUUID() };
    const sent = request<DraftAnswer>("POST", "/" + encodeURIComponent(record.id) + "/draft-questions", body, undefined, asked.key)
      .finally(() => { button.disabled = ask.inert = false; });
    try {
      const payload = await sent;
      asked = null;
      if (payload.status === "needs_input") {
        if (here()) { if (show(payload.interaction) && payload.truncated) note(uiText.text("common.model.answer-truncated"), false); }
        else { waiting = { id: record.id, interaction: payload.interaction }; tell("form.ai.asks-elsewhere"); }
      } else {
        if (here()) close();
        await done(payload.form, body.prompt);
        // A cut-short answer is kept as drafted; the platform's one sentence says so beside it (104-1b).
        if (payload.truncated && here()) note(uiText.text("common.model.answer-truncated"), false);
      }
    } catch (failure) {
      if (isAbort(failure)) return;
      if (!here()) { tell("form.ai.failed-elsewhere"); return; }
      const errors = (failure as { details?: { errors?: Record<string, string> } }).details?.errors;
      if (bound && errors) { bound.showErrors(errors, { focus: true }); note("", false); }
      else if (extra.interaction && (failure as FormFailure).code === "actions.configuration_changed") note(uiText.text("form.ai.binding-changed"), true);
      // Whether questions were added is not known: reading the form again shows it.
      // The card and its picks stay until the reread has shown the form; one the person declines (unsaved edits) changes nothing.
      // Once the person has looked, the next ask is a new one.
      else showFailure(failure, { check_result: () => {
        void reread().then(read => { if (read) { asked = null; close(); note("", false); } }, (next: unknown) => showFailure(next));
      } });
    }
  };
  const show = (interaction: InteractionRequest): boolean => {
    close();
    if (!interaction.view) { note(uiText.text("form.ai.cannot-draw"), true); return false; }
    const template = document.createElement("template"); template.innerHTML = renderInteractionQuestion(interaction.view);
    const card = template.content.firstElementChild;
    if (!(card instanceof HTMLElement)) return false;
    ask.append(card); ask.hidden = false; note("", false);
    const client = host.interaction(card, { onSubmit: () => send({ interaction: { interaction_id: interaction.interaction_id, values: client.read() } }) });
    bound = client;
    requestAnimationFrame(() => bound?.focusField("q0"));
    return true;
  };
  /** The form now open: questions the model asked about it while the person was elsewhere are shown. */
  const resume = () => {
    if (!waiting || waiting.id !== form()?.id) return;
    const { interaction } = waiting;
    waiting = null;
    show(interaction);
  };
  return { start: () => send({}), close, resume };
}
