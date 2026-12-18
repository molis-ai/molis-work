import { compositionTail } from "../composer-rules.js";
import type { composerMemory } from "./composer-storage.js";
import type { ComposerFileFact, ComposerHandle, ComposerOptions } from "@molis-ai/molis-work-plugin-sdk/page-globals";

/**
 * The hand-over between the composer's two scripts: `composer-loader.ts` (in every page's own script, the public
 * `window.molisComposer`) fetches the program from `COMPOSER_ASSET`, and the program (`composer.ts`) leaves its mount here.
 * Nothing else reads it; pages call `window.molisComposer`.
 */

export const COMPOSER_ASSET = "/assets/molis-work-composer.js";

export type ComposerMount = (root: HTMLElement, options: ComposerOptions, memory: ReturnType<typeof composerMemory>, composition?: ReturnType<typeof compositionTail>) => { handle: ComposerHandle; send(mode?: "after-run"): Promise<void> };

/** A framed page can return file facts instead of the original File object. */
export const replacesFile = (file: File, replacing: readonly ComposerFileFact[]) =>
  replacing.some(one => one === file || (one.name === file.name && one.size === file.size && one.type === file.type && one.lastModified === file.lastModified));

/** A candidate can finish on the first screen and its Enter reach the full editor. */
export function composerComposition(field: HTMLTextAreaElement, signal: AbortSignal, tail = compositionTail()) {
  field.addEventListener("compositionstart", tail.reset, { signal });
  field.addEventListener("compositionend", event => tail.ended(event.timeStamp), { signal });
  field.addEventListener("blur", tail.reset, { signal });
  field.addEventListener("beforeinput", event => {
    if (!event.isComposing && tail.lineBreak(event)) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, { capture: true, signal });
  return tail;
}

/** Clipboard and drop data are readable only during the event, even when the
 * shared program has not arrived. Text-only paste keeps its native undo. */
export function composerFileEvents(box: HTMLElement, field: HTMLTextAreaElement, signal: AbortSignal, take: (files: File[]) => void) {
  const receive = (event: Event, data: DataTransfer | null) => {
    if (!data?.files.length) return;
    event.preventDefault();
    if (!field.disabled) take([...data.files]);
  };
  box.addEventListener("dragover", event => { if (event.dataTransfer?.types.includes("Files")) event.preventDefault(); }, { signal });
  box.addEventListener("drop", event => receive(event, event.dataTransfer), { signal });
  field.addEventListener("paste", event => receive(event, event.clipboardData), { signal });
}

declare global {
  /** The composer's program, once `/assets/molis-work-composer.js` has run in this document. */
  var molisComposerProgram: ComposerMount | undefined;
  /** The program's picture dialog (`picture.ts`), which `window.molisPicture` opens once the program is in. */
  var molisPictureProgram: ((opener: HTMLElement, picture: { src: string; title: string; close?: string }) => void) | undefined;
}
