import { keepDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ImMessage } from "@molis-ai/molis-work-contracts/services/im";
import type { NoteDraft, NoteSource } from "./drafts.js";
import { canCite, sourceLine, sourceOf, type NoteActions } from "./notes.js";
import { el, showError, type DiscussionState } from "./room-state.js";
import { pane } from "./steps.js";

/** Below this height the messages would keep hardly a line, so what is ticked is one line until it is asked for. */
export const ROOMY_PX = 560;

export interface OpenNote {
  conversation: string;
  /** Where its draft is kept, and under which name there. */
  kept: string;
  name: string;
  note: NoteDraft;
  /** As it was when opened. Left like that, it leaves nothing behind. */
  first: string;
  /** The way back as it was then: Escape puts this away before it goes further back. */
  depth: number;
  busy: boolean;
  /** It will not outlive this window. */
  onlyHere: boolean;
  error: DiscussionState["error"];
  paint(): void;
}

export interface NoteFormHost {
  state: DiscussionState;
  actions: NoteActions;
  ready(note: NoteDraft): boolean;
  read(id: string): ImMessage | null | undefined;
  lookUp(source: NoteSource): Promise<void>;
  change(mine: OpenNote, what: Partial<NoteDraft>): void;
  cite(mine: OpenNote, source: NoteSource, on: boolean): void;
  save(mine: OpenNote): Promise<void>;
  discard(mine: OpenNote): void;
  leave(): void;
}

export const wordsIn = ({ text, open, sources }: NoteDraft) => JSON.stringify([text, open, sources.map(({ id }) => id)]);

/** In a low window the form scrolls with what is said around it: no further than brings all of it into view, or `part` where not all fits. */
export function showNotePart(part: Element | null | undefined): void {
  const container = pane(),
    form = container?.querySelector<HTMLElement>("[data-discussion-note]");
  if (!container || !form) return;
  container.scrollTop = 0;
  form.scrollIntoView({ block: "nearest" });
  part?.scrollIntoView({ block: "nearest" });
}

export function unmarkNote(container: HTMLElement | null): void {
  container?.removeAttribute("data-recording");
  container?.querySelector("[data-discussion-note]")?.replaceChildren();
  for (const tick of container?.querySelectorAll("[data-discussion-tick]") ?? []) tick.remove();
}

/** The messages have less room now: the one it began from stays in view. While it does so by itself, they go on following the newest. */
export function holdMessageInView(actions: NoteActions, message: ImMessage): void {
  const row = pane()?.querySelector<HTMLElement>('[data-message="' + CSS.escape(message.id) + '"]'),
    stream = row?.parentElement;
  if (!row || !stream) return;
  const box = stream.getBoundingClientRect(),
    at = row.getBoundingClientRect(),
    room = Math.max(8, stream.clientHeight - at.height - 8),
    // Following, they come to stand at their new end.
    top = at.top - box.top - (stream.dataset.follow === "following" ? stream.scrollHeight - stream.clientHeight - stream.scrollTop : 0);
  if (top >= 0 && top + at.height <= stream.clientHeight) return;
  actions.hold(message, Math.min(Math.max(at.top - box.top, 8), room));
}

/** One tick on each message that can be a source, where its other buttons were. */
export function syncNoteTicks(
  state: DiscussionState,
  mine: OpenNote,
  getOpen: () => OpenNote | null,
  here: (candidate: OpenNote | null) => boolean,
  cite: (candidate: OpenNote, source: NoteSource, on: boolean) => void,
): void {
  const { t } = globalThis,
    container = pane(),
    ticked = new Set(mine.note.sources.map(({ id }) => id));
  const put = (host: HTMLElement | null | undefined, message: ImMessage) => {
    if (!host) return;
    let box = host.querySelector<HTMLInputElement>("[data-discussion-tick] input");
    if (!box) {
      const label = el("label", "mw-disc-tick");
      label.dataset.discussionTick = message.id;
      // It stands in the log of messages, where whatever is added is read out. This is no news.
      label.setAttribute("aria-live", "off");
      box = el("input", "mw-check");
      box.type = "checkbox";
      box.setAttribute("aria-label", t.text("workbench.discussion.conclusion-use-source", { text: sourceLine(message) }));
      box.addEventListener("change", (event) => {
        const current = getOpen();
        if (current && here(current) && !current.busy) cite(current, sourceOf(message), (event.target as HTMLInputElement).checked);
      });
      label.append(box);
      host.append(label);
    }
    box.checked = ticked.has(message.id);
    box.disabled = mine.busy;
  };
  for (const message of state.messages)
    if (canCite(message))
      put(container?.querySelector<HTMLElement>('[data-message="' + CSS.escape(message.id) + '"] > .mw-disc-msg-head'), message);
  const { sourceMessage } = state;
  if (sourceMessage && canCite(sourceMessage)) put(container?.querySelector<HTMLElement>(".mw-disc-source-bar"), sourceMessage);
}

function renderSourceRows(
  mine: OpenNote,
  rows: ReadonlyArray<{ source: NoteSource; message: ImMessage | null | undefined }>,
  list: HTMLElement,
  text: HTMLTextAreaElement,
  { state, actions, cite }: Pick<NoteFormHost, "state" | "actions" | "cite">,
): void {
  const { t } = globalThis;
  const active = list.contains(document.activeElement) ? [...list.children].findIndex((row) => row.contains(document.activeElement)) : -1;
  list.replaceChildren(
    ...rows.map(({ source, message }) => {
      const row = el("div", "mw-disc-note-source"),
        words = el(
          "button",
          "mw-disc-quote-copy",
          message
            ? sourceLine(message)
            : message === null
              ? t.text("workbench.discussion.message-unavailable")
              : t.text("workbench.discussion.quote-loading"),
        );
      words.type = "button";
      words.addEventListener("click", () => {
        // Beside the form already: gone to without a way back to keep.
        if (source.threadId === state.target.threadId) void actions.selectTarget(source.threadId, source.id, true);
        else actions.follow(source.threadId, source.id, { message: "", act: "note-source-" + source.id });
      });
      words.dataset.discussionAct = "note-source-" + source.id;
      words.disabled = !message;
      row.append(words);
      row.insertAdjacentHTML(
        "beforeend",
        renderButton({ variant: "ghost", size: "sm", icon: "x", iconOnly: true, label: t.text("workbench.discussion.conclusion-remove-source", { text: words.textContent! }) }),
      );
      const remove = row.lastElementChild as HTMLButtonElement;
      remove.disabled = mine.busy;
      remove.addEventListener("click", () => cite(mine, source, false));
      return row;
    }),
  );
  // The row under the keyboard is gone: the next one takes its place, or the words.
  if (active >= 0) (list.children[Math.min(active, list.childElementCount - 1)]?.querySelector<HTMLElement>("button:last-child") ?? text).focus();
}

export function drawNoteForm(mine: OpenNote, host: HTMLElement, roomy: boolean, formHost: NoteFormHost): HTMLTextAreaElement {
  const { t } = globalThis,
    { note } = mine,
    { ready, read, lookUp, change, save, discard, leave } = formHost,
    form = el("form", "mw-disc-note"),
    head = el("div", "mw-disc-step-head"),
    text = el("textarea", "mw-textarea"),
    sources = el("details", "mw-disclosure mw-disc-conclusion-sources"),
    fold = el("summary", ""),
    count = el("span", ""),
    list = el("div", "mw-disc-note-sources"),
    unsettled = el("label", "mw-check-row"),
    box = el("input", "mw-check"),
    status = el("p", "mw-disc-step-status"),
    foot = el("div", "mw-disc-note-foot"),
    acts = el("div", "mw-disc-step-acts"),
    title = note.revises
      ? t.text("workbench.discussion.conclusion-revising", { version: note.revises.version })
      : t.text("workbench.discussion.record-conclusion");
  const button = (label: string, variant: "ghost" | "primary", attrs: Record<string, string>) => {
    const slot = el("span", "");
    slot.innerHTML = renderButton({ label, variant, size: "sm", attrs });
    return slot.firstElementChild as HTMLButtonElement;
  };
  form.setAttribute("aria-label", title);
  head.append(el("strong", "", title));
  head.insertAdjacentHTML(
    "beforeend",
    renderButton({ variant: "ghost", size: "sm", icon: "x", iconOnly: true, label: t.text("workbench.discussion.conclusion-fold") }),
  );
  head.querySelector("button")!.addEventListener("click", leave);
  text.rows = 2;
  text.dataset.discussionNoteText = "";
  text.placeholder = t.text("workbench.discussion.conclusion-write");
  text.setAttribute("aria-label", t.text("workbench.discussion.conclusion-label"));
  text.value = note.text;
  text.addEventListener("input", () => change(mine, { text: text.value }));
  sources.open = roomy;
  count.setAttribute("role", "status");
  fold.append(count);
  sources.append(fold, list);
  box.type = "checkbox";
  box.checked = note.open;
  box.addEventListener("change", () => change(mine, { open: box.checked }));
  // Enter on a tick box does not save it.
  box.addEventListener("keydown", (event) => {
    if (event.key === "Enter") event.preventDefault();
  });
  unsettled.append(box, el("span", "", t.text("workbench.discussion.conclusion-unsettled")));
  status.setAttribute("role", "status");
  const drop = button(t.text("workbench.discussion.conclusion-discard"), "ghost", {}),
    send = button(t.text("workbench.discussion.conclusion-save"), "primary", { "data-discussion-note-save": "" });
  send.type = "submit";
  drop.addEventListener("click", () => discard(mine));
  acts.append(drop, send);
  foot.append(unsettled, acts);
  form.append(head, text, sources, status, foot);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void save(mine);
  });
  let listed = "";
  mine.paint = () => {
    text.readOnly = mine.busy;
    box.disabled = mine.busy;
    drop.disabled = mine.busy;
    send.disabled = !ready(note);
    send.setAttribute("aria-disabled", String(mine.busy));
    form.setAttribute("aria-busy", String(mine.busy));
    count.textContent = note.sources.length
      ? t.text("workbench.discussion.conclusion-sources", { count: note.sources.length })
      : t.text("workbench.discussion.conclusion-pick-sources");
    status.classList.toggle("is-error", Boolean(mine.error));
    showError(status, mine.busy ? t.text("workbench.discussion.conclusion-saving") : mine.error);
    keepDraft([text], !mine.onlyHere);
    const rows = note.sources.map((source) => {
      const message = read(source.id);
      if (message === undefined) void lookUp(source);
      return { source, message };
    });
    const now = JSON.stringify([mine.busy, rows.map(({ source, message }) => [source.id, message === undefined ? 0 : message ? 1 : 2])]);
    if (now === listed) return;
    listed = now;
    renderSourceRows(mine, rows, list, text, formHost);
  };
  mine.paint();
  host.replaceChildren(form);
  window.molisFit?.(text);
  return text;
}
