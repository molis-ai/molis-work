import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { api, contextPath } from "../onboarding/api.js";
import type { Taker } from "../onboarding/types.js";
import type { SessionJourney, SessionNote } from "./organize-view.js";

export const roundPath = (id: string) => contextPath + "/" + encodeURIComponent(id);

/** Send only text and checkmarks as edits. The host retains the original labels, roles, positions and quotes. */
export function noteInput(note: SessionNote, receiver: string) {
  return {
    title: note.title,
    body: note.items.filter(item => item.keep).map(item => `${item.text} [${item.label}]`).join("\n\n"),
    items: note.items.map(({ text, keep }) => ({ text, keep })),
    ...(receiver ? { documents_taker: receiver } : {}),
  };
}

/** Keep the editor mounted while a citation is open. A draft reply acknowledges one edit and never replaces later input. */
export function editNote(shell: HTMLElement, journey: SessionJourney, takers: Taker[], initial: string, alive: () => boolean, expired: () => void) {
  const { id, project_id } = journey;
  const note = journey.summary!;
  const save = shell.querySelector<HTMLButtonElement>('[data-organize="save"]')!;
  const error = shell.querySelector<HTMLElement>("[data-draft-error]")!;
  const hint = shell.querySelector<HTMLElement>("[data-required]")!;
  let receiver = initial;
  let version = 0, written = 0, timer = 0;
  let pending: { version: number; done: Promise<boolean> } | undefined;
  const payload = () => noteInput(note, receiver);

  function validate() {
    const valid = !!note.title.trim() && note.items.some(item => item.keep) && note.items.every(item => !item.keep || item.text.trim());
    save.disabled = !valid || !takers.some(t => t.plugin_id === receiver);
    hint.hidden = valid;
  }

  async function write(input: ReturnType<typeof payload>) {
    if (!alive()) return false;
    const result = await api<SessionJourney>(roundPath(id) + "/draft", input).catch(error => {
      if (stepOf(error) !== "check_result" || !alive()) throw error;
      return api<SessionJourney>(roundPath(id) + "?project=" + encodeURIComponent(project_id));
    });
    if (!alive()) return false;
    if (result.id !== id || result.project_id !== project_id || result.phase !== "review" || !result.summary) {
      expired();
      return false;
    }
    const saved = result.summary;
    return saved.title === input.title && saved.items.length === input.items.length &&
      saved.items.every((item, i) => item.text === input.items[i]!.text && item.keep === input.items[i]!.keep) &&
      (!input.documents_taker || result.documents_taker === input.documents_taker);
  }

  function flush(): Promise<boolean> {
    clearTimeout(timer);
    if (version === written) return Promise.resolve(true);
    if (pending?.version === version) return pending.done;
    const at = version, input = payload();
    const request = pending ? pending.done.then(() => write(input)) : write(input);
    const done = request.catch(() => false).then(ok => {
      if (ok) written = at;
      if (pending?.version === at) {
        pending = undefined;
        error.hidden = ok;
        if (!ok && error.isConnected) error.scrollIntoView({ block: "nearest" });
      }
      return ok;
    });
    pending = { version: at, done };
    return done;
  }

  shell.addEventListener("input", event => {
    const input = event.target;
    if (input instanceof HTMLTextAreaElement && input.dataset.edit !== undefined) {
      note.items[Number(input.dataset.edit)]!.text = input.value;
    } else if (input instanceof HTMLInputElement && input.hasAttribute("data-note-title")) {
      note.title = input.value;
    } else if (input instanceof HTMLInputElement && input.dataset.keep !== undefined) {
      note.items[Number(input.dataset.keep)]!.keep = input.checked;
    } else if (input instanceof HTMLInputElement && input.name === "documents-taker" && input.checked) {
      receiver = input.value;
    } else return;
    version++;
    validate();
    clearTimeout(timer);
    timer = window.setTimeout(() => void flush(), 350);
  });
  validate();
  return { flush, payload, dispose: () => clearTimeout(timer) };
}
