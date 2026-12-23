/// <reference lib="dom" />

import type { AutosaveController, AutosaveState } from "./page-globals.js";

/** What an editor page has under way, without freezing the page: typing goes on, and only the pressed button waits. */
export interface PageWork {
  /** Counts as work (`aria-busy` on the page's root) and holds nothing else up: a model's answer, for one. */
  track<T>(work: () => Promise<T>): Promise<T>;
  /** Runs after the earlier ones, in the order asked: a press made during another waits for it instead of being lost. Starts at once when none is out. */
  inTurn<T>(work: () => Promise<T>): Promise<T>;
  /** The platform's wait on the pressed button alone (`molisBusy`). A row, a tab or a back arrow has no waiting look: it just runs. */
  press<T>(button: HTMLButtonElement | null, work: () => Promise<T>): Promise<T>;
  /**
   * Opens what the person chose, in turn. A later choice supersedes it at once, even while it is still being read: what comes next
   * does not wait for that read. `open` must stop where its signal says, and stores what is open before it replaces it.
   */
  choose(open: (signal: AbortSignal) => Promise<void>): Promise<void>;
  /** Gives up the choice still being opened, if there is one. */
  unchoose(): void;
}

/**
 * One per mounted page. The page must let its saves carry edits made during another write (send what differs from the version it last
 * read, see `/merge`), since fields stay open the whole time.
 */
export function createPageWork(root: HTMLElement): PageWork {
  let working = 0, last: Promise<void> | null = null, choice: AbortController | null = null;
  const track = async <T>(work: () => Promise<T>): Promise<T> => {
    working += 1;
    root.setAttribute("aria-busy", "true");
    try { return await work(); }
    finally { working -= 1; root.setAttribute("aria-busy", String(working > 0)); }
  };
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => track(() => {
    const run = last ? last.then(work) : work();
    const turn = run.then(() => {}, () => {}).then(() => { if (last === turn) last = null; });
    last = turn;
    return run;
  });
  return {
    track, inTurn,
    choose: open => {
      choice?.abort();
      const mine = choice = new AbortController(), { signal } = mine;
      const superseded = new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      return inTurn(async () => {
        if (signal.aborted) return;
        const opened = open(signal);
        // Superseded, it ends on its own later, and how it ends no longer matters to anyone.
        opened.catch(() => {});
        try { await Promise.race([opened, superseded]); }
        finally { if (choice === mine) choice = null; }
      });
    },
    unchoose: () => choice?.abort(),
    press: (button, work) => button?.matches(".mw-btn") && window.molisBusy ? window.molisBusy(button, work) : work(),
  };
}

/**
 * What a text field shows once what was sent from it is stored. A store keeps a title without its outer spaces, so the space typed
 * before the next word comes back missing: that, like anything typed since sending, stays in the field. Only words another writer
 * stored instead replace what was sent.
 */
export function fieldAfterSave(now: string, sent: string, saved: string): string {
  return now !== sent || saved === sent.trim() ? now : saved;
}

/** The save line's words, in the plugin's own language pack. */
export interface SaveLineWords {
  readonly unsaved: string;
  readonly saving: string;
  readonly saved: string;
  readonly failed: string;
  readonly retry: string;
}

/**
 * The save line beside a title, in the platform's five states (`window.molisAutosave`): nothing at rest, then unsaved, saving (past
 * 250ms), saved (for a moment), or failed with a button that tries again. Why it failed belongs on the page's note line. The page sends
 * its own saves: call `markDirty` on an edit and `flush` when one goes out; `save` returns the one that is out. Dispose it with its record.
 */
export function followSave(line: HTMLElement, options: { readonly words: SaveLineWords; save(): Promise<unknown>; retry(): void }): AutosaveController | null {
  const { words } = options;
  const paint = (state: AutosaveState) => {
    line.className = "mw-status mw-status--plain mw-status--" + (state === "error" ? "blocked" : "quiet");
    if (state === "idle") { line.removeAttribute("data-mw-state"); line.replaceChildren(); return; }
    line.dataset.mwState = state === "error" ? "failed" : state === "dirty" ? "unsaved" : state;
    line.textContent = state === "error" ? words.failed : state === "dirty" ? words.unsaved : words[state];
    if (state !== "error") return;
    const again = document.createElement("button");
    again.type = "button";
    again.className = "mw-btn mw-btn--link";
    again.dataset.saveRetry = "";
    again.textContent = words.retry;
    again.addEventListener("click", options.retry);
    line.append(again);
  };
  // The page's own pause is shorter, so this one never sends anything first.
  return window.molisAutosave?.(line, options.save, { debounceMs: 1000, onStateChange: paint }) ?? null;
}

export interface SaveWatcherOptions {
  readonly line: HTMLElement;
  readonly words: SaveLineWords;
  save(): Promise<unknown>;
  retry(): void;
}

export interface SaveWatcher {
  readonly current: AutosaveController | null;
  /** Dispose any prior autosave controller and bind a fresh one for the active record. */
  watch(override?: Partial<SaveWatcherOptions>): AutosaveController | null;
  markDirty(): void;
  flush(): Promise<boolean>;
  dispose(): void;
}

/** Lifecycle wrapper around `followSave` that disposes the previous controller before binding the next record. */
export function createSaveWatcher(options: SaveWatcherOptions): SaveWatcher {
  let controller: AutosaveController | null = null;
  return {
    get current() { return controller; },
    watch(override) {
      controller?.dispose();
      controller = followSave(override?.line ?? options.line, {
        words: override?.words ?? options.words,
        save: override?.save ?? options.save,
        retry: override?.retry ?? options.retry,
      });
      return controller;
    },
    markDirty() { controller?.markDirty(); },
    flush() { return controller ? controller.flush() : Promise.resolve(true); },
    dispose() { controller?.dispose(); controller = null; },
  };
}
