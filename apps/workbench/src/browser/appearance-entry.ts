import type { UiAppearanceChoice, UiAppearanceSelection, UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import type { WorkbenchAppearance } from "../appearance-document.js";
import { mountAppearancePicker, sameSelection } from "./appearance-picker.js";
import { mountDiscussionAppearance } from "./discussion-appearance.js";
import { mountDocumentAppearance, readDocumentAppearance } from "./appearance-view.js";
import { readEventStream } from "./event-stream.js";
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
 * window rereads. The top-level document listens to the Home's change stream; a frame inside it rereads when the top says the appearance
 * changed (a stale signal carries nothing, so the frame's own authorized read is what it shows).
 */
function mount(initial: WorkbenchAppearance): void {
  const request = globalThis.molisWorkRequest;
  const notice = document.querySelector<HTMLElement>("[data-appearance-notice]")!;
  const message = notice.querySelector("[data-appearance-message]")!, reread = notice.querySelector<HTMLButtonElement>("[data-appearance-read]")!;
  const settings = document.querySelector<HTMLElement>("[data-appearance-settings]");
  const signal = staleSignal("appearance"), top = window === window.top;
  let current = initial, lifetime = new AbortController(), refused = false;
  let readError = "", renderError = "", saveError = "", discussionFailed = false;

  function drawNotice(): void {
    message.textContent = renderError || readError || saveError
      || (discussionFailed ? uiText.text("common.appearance.window-couldnt-load-new-appearance-keeping-current-look") : "");
    notice.hidden = !message.textContent;
    notice.classList.toggle("is-visible", !notice.hidden);
    reread.hidden = refused || !(readError || renderError || discussionFailed);
  }

  function present(next: WorkbenchAppearance): void {
    current = next;
    readError = "";
    picker?.present(next);
    page.present(next);
    drawNotice();
  }

  function failed(error: unknown): void {
    if (lifetime.signal.aborted) return;
    if (ended(error)) { refused = true; stream.stop(); }
    readError = uiText.text(refused ? "workbench.appearance-entry.pages-session-has-ended" : "workbench.appearance-entry.appearance-couldnt-be-read-try-again");
    drawNotice();
  }

  async function read(): Promise<void> {
    if (refused) return;
    const { signal: aborted } = lifetime;
    const reply = await request<{ current: WorkbenchAppearance }>(path, { control: true, signal: aborted });
    aborted.throwIfAborted();
    // A write in flight answers with what it wrote; a read that started before it must not draw over it.
    if (!writing) present(reply.current);
  }
  const reading = () => read().catch(failed);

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
      try {
        const reply = await request<{ current: WorkbenchAppearance }>(path, { body: { choice }, signal: lifetime.signal });
        saveError = "";
        present(reply.current);
        signal.notify();
        if (queued) continue;
        if (undoTo) window.molisToast?.(uiText.text("workbench.appearance-entry.undone"), { tone: "success", duration: "short" });
        else window.molisToast?.(uiText.text("workbench.appearance-entry.changed-to-name", { name: picker?.name(reply.current.selection) ?? "" }),
          { tone: "success", undo: () => apply({ kind: "selection", selection: before }, before) });
      } catch (error) {
        if (lifetime.signal.aborted) break;
        if (ended(error)) { failed(error); break; }
        saveError = uiText.text("workbench.appearance-entry.save-failed");
        drawNotice();
        // A reply can be lost after the Home wrote: the reread says what it holds, and if that is what was asked for there is nothing to retry.
        void reading().then(() => {
          if (choice.kind === "selection" && !writing && sameSelection(current.selection, choice.selection)) { saveError = ""; drawNotice(); }
        });
      }
    }
    writing = false;
  }

  const picker = settings ? mountAppearancePicker(settings, initial, selection => apply({ kind: "selection", selection })) : undefined;
  const page = mountDocumentAppearance(initial, problem => {
    renderError = problem === "partial" ? uiText.text("workbench.appearance-entry.partial-appearance")
      : problem === "loading-failed" ? uiText.text("workbench.appearance-entry.update-failed") : "";
    drawNotice();
  });
  const discussion = mountDiscussionAppearance(failed => { discussionFailed = failed; drawNotice(); });
  const restore = () => apply({ kind: "restore" });
  globalThis.molisWorkRestoreAppearance = restore;

  // The top-level document hears the Home's changes and tells its frames; a frame waits to be told.
  const stream = top ? changeStream() : { start() {}, stop() {} };
  if (!top) signal.onStale(reading);
  function changeStream() {
    let connection: AbortController | undefined, retry: ReturnType<typeof setTimeout> | undefined, delay = 1000, connected = false;
    const changed = () => { void reading().then(() => signal.notify()); };
    async function connect(): Promise<void> {
      if (connection || refused || document.hidden || lifetime.signal.aborted) return;
      const mine = connection = new AbortController();
      try {
        const reply = await request<Response>(`${path}/events`, { method: "GET", control: true, as: "response",
          signal: mine.signal, headers: { accept: "text/event-stream" } });
        if (ended(reply)) { failed(reply); return; }
        if (reply.status !== 200 || !reply.body) return;
        await readEventStream(reply.body, {
          message(_data, name) {
            if (mine.signal.aborted) return;
            delay = 1000;
            // The first `ready` finds the page as it was drawn; a later one (a reconnect) may have missed changes.
            if (name === "changed" || (name === "ready" && connected)) changed();
            if (name === "ready") connected = true;
          },
        });
      } catch { /* The next connection reads again. */ }
      finally {
        if (connection === mine) connection = undefined;
        if (!mine.signal.aborted && !refused && !document.hidden) {
          retry = setTimeout(() => { void connect(); }, delay);
          delay = Math.min(15_000, delay * 2);
        }
      }
    }
    return {
      start() { void connect(); },
      stop() { clearTimeout(retry); connection?.abort(); connection = undefined; },
    };
  }
  document.addEventListener("visibilitychange", () => {
    if (!top) return;
    if (document.hidden) stream.stop();
    else { void reading(); stream.start(); }
  });
  window.addEventListener("pagehide", () => { stream.stop(); lifetime.abort(); });
  window.addEventListener("pageshow", event => {
    // Account isolation can discard a cached document; the replacement page reads for itself.
    if (!event.persisted || globalThis.molisWorkAccountTransition?.preparing) return;
    lifetime = new AbortController();
    void reading();
    stream.start();
  });
  stream.start();

  document.addEventListener("click", event => {
    if (event.target instanceof Element && event.target.closest("[data-appearance-restore]")) restore();
  });
  reread.addEventListener("click", () => {
    if (discussion && discussionFailed && !renderError && !readError) discussion.retry();
    else void reading();
  });
  notice.querySelector("[data-appearance-dismiss]")?.addEventListener("click", () => {
    readError = ""; saveError = ""; discussionFailed = false; page.dismissProblem();
    drawNotice();
  });
  drawNotice();
}

const initial = readDocumentAppearance();
if (initial && document.querySelector("[data-appearance-notice]")) mount(initial);
