import type { UiAppearanceChoice, UiAppearanceSelection, UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import type { WorkbenchAppearance, WorkbenchAppearanceChoices } from "../settings-appearance.js";
import { appearanceRef, ensureAppearanceSheet, mountDocumentAppearance, readDocumentAppearance, setAppearanceScope } from "./appearance-view.js";
import { subscribeShellEvents } from "./shell-event-stream.js";

const uiText = globalThis.t;
const path = "/api/ui/appearance";
/** How long a burst of "it changed" waits before the one reread it causes. */
const SETTLE_MS = 250;

declare global {
  var molisWorkLookFade: (commit: () => void) => boolean;
  var molisWorkRestoreAppearance: (() => void) | undefined;
}

const status = (error: unknown) => (error as Partial<UiRequestFailure> | null)?.status;
const ended = (error: unknown) => status(error) === 401 || status(error) === 403;

/**
 * "Something about `topic` changed; read it again." One same-origin document says it, every other one that listens rereads through its own
 * authorized request. The message carries nothing: whatever a sender puts in it is never read, so a sender can at most cause a reread, and a
 * burst of them causes one (a message during a reread asks for one more after it).
 */
export function staleSignal(topic: string) {
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(`molis-work:stale:${topic}`) : null;
  return {
    notify(): void { channel?.postMessage(null); },
    onStale(reread: () => Promise<unknown>): () => void {
      if (!channel) return () => {};
      let timer: ReturnType<typeof setTimeout> | undefined, running = false, again = false;
      const run = () => {
        timer = undefined;
        if (running) { again = true; return; }
        running = true;
        void reread().catch(() => { /* The reader reports its own failure. */ }).finally(() => {
          running = false;
          if (again) { again = false; schedule(); }
        });
      };
      const schedule = () => { timer ??= setTimeout(run, SETTLE_MS); };
      channel.addEventListener("message", schedule);
      return () => { channel.removeEventListener("message", schedule); clearTimeout(timer); };
    },
    /** Leaves the topic: no more sending or hearing on this handle. */
    close(): void { channel?.close(); },
  };
}

export function sameSelection(one: UiAppearanceSelection, two: UiAppearanceSelection): boolean {
  return appearanceRef(one.skin) === appearanceRef(two.skin) && one.mono?.id === two.mono?.id && one.mono?.revision === two.mono?.revision
    && (one.font.policy === "follow-skin" ? two.font.policy === "follow-skin"
      : two.font.policy === "pinned" && appearanceRef(one.font.scheme) === appearanceRef(two.font.scheme));
}

const skinChoice = (choices: WorkbenchAppearanceChoices, id: string) => choices.skins.find(skin => skin.ref.id === id);

/** The cards and font buttons say which look is in use: that card and those buttons are pressed. */
function drawPickerChoices(root: HTMLElement, current: WorkbenchAppearance): void {
  for (const card of root.querySelectorAll<HTMLElement>("[data-look-card]")) {
    const inUse = card.dataset.lookCard === current.snapshot.skin.id;
    card.querySelector("button")!.setAttribute("aria-pressed", String(inUse));
  }
  const { selection } = current;
  const fontId = selection.font.policy === "pinned" ? selection.font.scheme.id : "follow";
  for (const button of root.querySelectorAll<HTMLElement>("[data-appearance-font], [data-appearance-mono]")) {
    const selected = button.dataset.appearanceFont !== undefined ? fontId === button.dataset.appearanceFont : (selection.mono?.id ?? "") === button.dataset.appearanceMono;
    button.setAttribute("aria-pressed", String(selected));
  }
}

/**
 * Settings › Interface and language (113 ⑩): a click on a skin or font applies it immediately. The summary
 * and its expandable sample follow the same selection. The toast offers undo.
 */
export function mountAppearancePicker(root: HTMLElement, initial: WorkbenchAppearance, apply: (selection: UiAppearanceSelection) => void,
  pending: () => { choice: UiAppearanceChoice | undefined; unconfirmed: boolean }) {
  const choices = JSON.parse(root.querySelector("[data-appearance-choices]")!.textContent!) as WorkbenchAppearanceChoices;
  const baseline: UiAppearanceSelection = { skin: choices.baseline.skin, font: { policy: "follow-skin" }, mono: null };
  const proof = root.querySelector<HTMLElement>(".mw-look-proof")!, canvas = proof.querySelector<HTMLElement>(".mw-look-proof__canvas")!;
  const title = proof.querySelector<HTMLElement>(".mw-card__description")!;
  const recommendation = root.querySelector<HTMLElement>("[data-appearance-recommendation]")!;
  const font = (id: string) => choices.fonts.find(font => font.ref.id === id);
  let current = initial;

  /** The words for a selection: its skin, then its interface and monospace fonts. */
  function name(selection: UiAppearanceSelection): string {
    const scheme = selection.font.policy === "pinned" ? selection.font.scheme : skinChoice(choices, selection.skin.id)?.recommended_font;
    const names = [skinChoice(choices, selection.skin.id)?.name_ref, scheme && font(scheme.id)?.name_ref, selection.mono && font(selection.mono.id)?.name_ref];
    return names.flatMap(ref => ref ? [globalThis.say.text("literal" in ref ? ref : { ...ref, owner: "workbench" })] : []).join(" · ");
  }

  function draw(): void {
    drawPickerChoices(root, current);
    const skin = skinChoice(choices, current.snapshot.skin.id);
    const recommended = skin && font(skin.recommended_font.id);
    recommendation.textContent = recommended ? uiText.text("workbench.settings-appearance.recommended-font", { font: recommended.name }) : "";
    const label = name(current.selection);
    title.textContent = uiText.text("workbench.appearance-picker.use-name", { name: label });
    canvas.parentElement?.setAttribute("aria-label", uiText.text("workbench.appearance-picker.specimen-name-picture-not-operable", { name: label }));
    canvas.querySelector("[data-look-code-name]")!.textContent = current.selection.skin.id;
    setAppearanceScope(canvas, current.snapshot);
  }

  root.addEventListener("click", event => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button") : null;
    if (!button) return;
    // Compose rapid presses on the last choice asked for. The specimen still shows the most recent confirmed look.
    const { choice, unconfirmed } = pending();
    const base = choice?.kind === "restore" ? baseline : choice?.selection ?? current.selection;
    const skinId = button.closest<HTMLElement>("[data-look-card]")?.dataset.lookCard;
    let next: UiAppearanceSelection | undefined;
    if (skinId && button.classList.contains("mw-look-card__pick")) next = { ...base, skin: skinChoice(choices, skinId)!.ref };
    else if (button.dataset.appearanceFont !== undefined) next = { ...base, font: button.dataset.appearanceFont === "follow"
      ? { policy: "follow-skin" } : { policy: "pinned", scheme: font(button.dataset.appearanceFont)!.ref } };
    else if (button.dataset.appearanceMono !== undefined) next = { ...base, mono: button.dataset.appearanceMono ? font(button.dataset.appearanceMono)!.ref : null };
    if (next && (unconfirmed || !sameSelection(next, base))) apply(next);
  });
  const visibility = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    visibility.disconnect();
    void ensureAppearanceSheet(choices.stylesheet).catch(() => { /* Putting a look to use loads its sheet again. */ });
  });
  visibility.observe(root);
  draw();
  return { name, baseline, present(next: WorkbenchAppearance) { current = next; draw(); } };
}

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
  let unconfirmed: { choice: UiAppearanceChoice; checking: boolean } | undefined;

  function drawNotice(): void {
    message.textContent = renderError || readError || (unconfirmed ? uiText.text(unconfirmed.checking
      ? "workbench.appearance-entry.checking-save" : "workbench.appearance-entry.save-failed") : "");
    notice.hidden = !message.textContent;
    notice.classList.toggle("is-visible", !notice.hidden);
    reread.hidden = refused || !(readError || renderError);
  }

  function present(next: WorkbenchAppearance): void {
    current = next;
    if (unconfirmed) {
      const { choice } = unconfirmed;
      if (choice.kind === "selection" ? sameSelection(next.selection, choice.selection)
        : next.stylesheet === null && next.selection.font.policy === "follow-skin" && next.selection.mono === null) unconfirmed = undefined;
      else unconfirmed.checking = false;
    }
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
    if (unconfirmed?.checking) { readError = ""; drawNotice(); }
    const seq = ++readSeq, { signal } = lifetime;
    try {
      const reply = await request<{ current: WorkbenchAppearance }>(path, { control: true, signal });
      if (seq === readSeq && !signal.aborted) present(reply.current);
    } catch (error) {
      if (seq === readSeq && !signal.aborted) failed(error);
    }
  }

  // Writes go one at a time and the last one asked for wins: a click while a write is out replaces what follows it.
  let writing: UiAppearanceChoice | undefined, queued: { choice: UiAppearanceChoice; undoTo?: UiAppearanceSelection } | undefined;
  function apply(choice: UiAppearanceChoice, undoTo?: UiAppearanceSelection): void {
    // A later press can also turn just a queued edit back to what is already being saved.
    const active = writing?.kind === "restore" ? picker?.baseline : writing?.selection;
    if (!undoTo && active && choice.kind === "selection" && sameSelection(active, choice.selection)) {
      queued = undefined;
      return;
    }
    queued = { choice, ...(undoTo ? { undoTo } : {}) };
    if (!writing) void drain();
  }
  async function drain(): Promise<void> {
    while (queued && !refused) {
      const { choice, undoTo } = queued, before = current.selection;
      writing = choice;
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
        unconfirmed = { choice, checking: true };
        rereadAfterWrite = true;
      }
    }
    writing = undefined;
    if (rereadAfterWrite) { rereadAfterWrite = false; void reading().then(() => signal.notify()); }
  }

  const picker = settings ? mountAppearancePicker(settings, initial, selection => apply({ kind: "selection", selection }),
    () => ({ choice: queued?.choice ?? writing, unconfirmed: !writing && !!unconfirmed })) : undefined;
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
