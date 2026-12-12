import type { UiAppearanceChoice, UiAppearanceSelection, UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import type { WorkbenchAppearance } from "../appearance-document.js";
import { mountAppearancePicker, sameSelection } from "./appearance-picker.js";
import { mountDocumentAppearance, readDocumentAppearance } from "./appearance-view.js";
import { subscribeShellEvents } from "./shell-event-stream.js";
import { staleSignal } from "./stale-signal.js";

const uiText = globalThis.t;
const path = "/api/ui/appearance";

declare global {
  var molisWorkLookFade: (commit: () => void) => boolean;
  var molisWorkRestoreAppearance: (() => void) | undefined;
}

const status = (error: unknown) => (error as Partial<UiRequestFailure> | null)?.status;
const ended = (error: unknown) => status(error) === 401 || status(error) === 403;

/**
 * The Home's appearance in this document (113 ⑩). A click puts a choice to use at once and the shared toast offers to undo it; every other
 * window rereads. The top-level document hears the Home's `platform` frame for the appearance on the shell's one event stream; a frame
 * inside it rereads when the top says the appearance changed (a stale signal carries nothing, so the frame's own authorized read is what it shows).
 */
function mount(initial: WorkbenchAppearance): void {
  const request = globalThis.molisWorkRequest;
  const notice = document.querySelector<HTMLElement>("[data-appearance-notice]")!;
  const message = notice.querySelector("[data-appearance-message]")!, reread = notice.querySelector<HTMLButtonElement>("[data-appearance-read]")!;
  const settings = document.querySelector<HTMLElement>("[data-appearance-settings]");
  const signal = staleSignal("appearance"), top = window === window.top;
  let current = initial, lifetime = new AbortController(), refused = false;
  let readError = "", renderError = "";
  let unconfirmed: UiAppearanceChoice | undefined;

  function drawNotice(): void {
    message.textContent = renderError || readError || (unconfirmed ? uiText.text("workbench.appearance-entry.save-failed") : "");
    notice.hidden = !message.textContent;
    notice.classList.toggle("is-visible", !notice.hidden);
    reread.hidden = refused || !(readError || renderError);
  }

  function present(next: WorkbenchAppearance): void {
    current = next;
    if (unconfirmed && (unconfirmed.kind === "selection" ? sameSelection(next.selection, unconfirmed.selection)
      : next.stylesheet === null && next.selection.font.policy === "follow-skin" && next.selection.mono === null)) unconfirmed = undefined;
    readError = "";
    picker?.present(next);
    page.present(next);
    drawNotice();
  }

  function failed(error: unknown): void {
    if (lifetime.signal.aborted) return;
    if (ended(error)) { refused = true; quiet(); }
    readError = uiText.text(refused ? "workbench.appearance-entry.pages-session-has-ended" : "workbench.appearance-entry.appearance-settings-unreadable");
    drawNotice();
  }

  let readSeq = 0, rereadAfterWrite = false;
  async function reading(): Promise<void> {
    if (refused) return;
    if (writing) { rereadAfterWrite = true; return; }
    const seq = ++readSeq, { signal } = lifetime;
    try {
      const reply = await request<{ current: WorkbenchAppearance }>(path, { control: true, signal });
      if (seq === readSeq && !signal.aborted) present(reply.current);
    } catch (error) {
      if (seq === readSeq && !signal.aborted) failed(error);
    }
  }

  // Writes go one at a time and the last one asked for wins: a click while a write is out replaces what follows it.
  let writing = false, queued: { choice: UiAppearanceChoice; undoTo?: UiAppearanceSelection } | undefined;
  function apply(choice: UiAppearanceChoice, undoTo?: UiAppearanceSelection): void {
    queued = { choice, ...(undoTo ? { undoTo } : {}) };
    if (!writing) void drain();
  }
  async function drain(): Promise<void> {
    writing = true;
    while (queued && !refused) {
      const { choice, undoTo } = queued, before = current.selection;
      queued = undefined;
      ++readSeq;
      try {
        const reply = await request<{ current: WorkbenchAppearance }>(path, { body: { choice }, signal: lifetime.signal });
        unconfirmed = undefined;
        present(reply.current);
        signal.notify();
        if (queued) continue;
        if (undoTo) window.molisToast?.(uiText.text("workbench.appearance-entry.undone"), { tone: "success", duration: "short" });
        else window.molisToast?.(uiText.text("workbench.appearance-entry.changed-to-name", { name: picker?.name(reply.current.selection) ?? "" }),
          { tone: "success", undo: () => apply({ kind: "selection", selection: before }, before) });
      } catch (error) {
        if (lifetime.signal.aborted) break;
        if (ended(error)) { failed(error); break; }
        // The reply can be lost even after the Home committed. Reconcile it with the next authorized read.
        unconfirmed = choice;
        drawNotice();
        rereadAfterWrite = true;
      }
    }
    writing = false;
    if (rereadAfterWrite) { rereadAfterWrite = false; void reading().then(() => signal.notify()); }
  }

  const picker = settings ? mountAppearancePicker(settings, initial, selection => apply({ kind: "selection", selection })) : undefined;
  const page = mountDocumentAppearance(initial, problem => {
    renderError = problem === "partial" ? uiText.text("workbench.appearance-entry.partial-appearance")
      : problem === "loading-failed" ? uiText.text("workbench.appearance-entry.update-failed") : "";
    drawNotice();
  });
  const restore = () => apply({ kind: "restore" });
  globalThis.molisWorkRestoreAppearance = restore;

  // The top-level document hears the Home's changes on the shell's one event stream and tells its frames; a frame waits to be told.
  let stream: { close(): void } | undefined;
  let stopStale: (() => void) | undefined;
  const changed = () => { void reading().then(() => signal.notify()); };
  function listen(): void {
    if (refused) return;
    if (!top) { stopStale ??= signal.onStale(reading); return; }
    if (stream) return;
    // A page drawn without the stream's cursor cannot replay what changed before it joined: it reads once on joining.
    const fromCursor = Boolean(document.querySelector('meta[name="molis-work-event-cursor"]'));
    let lost = !fromCursor;
    stream = subscribeShellEvents({
      frame(frame) {
        if (frame.kind === "reset" || frame.kind === "platform" && frame.topic === "appearance") changed();
      },
      status(state) {
        if (state === "lost") lost = true;
        else if (state === "open" && lost) { lost = false; changed(); }
      },
    }, fromCursor);
    if (!fromCursor) changed();
  }
  function quiet(): void { stream?.close(); stream = undefined; stopStale?.(); stopStale = undefined; }
  window.addEventListener("pagehide", () => { quiet(); lifetime.abort(); });
  window.addEventListener("pageshow", event => {
    // Account isolation can discard a cached document; the replacement page reads for itself.
    if (!event.persisted || globalThis.molisWorkAccountTransition?.preparing) return;
    lifetime = new AbortController();
    void reading();
    listen();
  });
  listen();

  document.addEventListener("click", event => {
    if (event.target instanceof Element && event.target.closest("[data-appearance-restore]")) restore();
  });
  reread.addEventListener("click", () => { void reading(); });
  notice.querySelector("[data-appearance-dismiss]")?.addEventListener("click", () => {
    readError = ""; unconfirmed = undefined; page.dismissProblem();
    drawNotice();
  });
  drawNotice();
}

const initial = readDocumentAppearance();
if (initial && document.querySelector("[data-appearance-notice]")) mount(initial);
