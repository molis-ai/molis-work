/// <reference lib="dom" />

/** A text field as dictation writes to it. */
export interface VoiceField {
  /** The recording begins: the words belong to the draft as it is now, at the caret as it is now. */
  mark(): void;
  /**
   * Puts the words in as if typed: at the mark, or with `here` at the caret as it is now. False, and nothing is put in, when the draft at
   * the mark is no longer this one.
   */
  insert(text: string, here: boolean): boolean;
}

/** A disabled fieldset can lock a field too. Inputs without a selection do not support setRangeText. */
export function canDictateInto(field: HTMLTextAreaElement | HTMLInputElement): boolean {
  return field.isConnected && !field.matches(":disabled") && !field.readOnly && field.selectionStart !== null;
}

/** `gone` is told once when the field left its page: nobody can finish or read what is being said for it. */
export function voiceField(field: HTMLTextAreaElement | HTMLInputElement, signal: AbortSignal, gone: () => void): VoiceField {
  let edits = 0, caret = 0, draft = "";
  const now = () => `${edits}:${field.value}`;
  field.addEventListener("input", () => { edits++; }, { signal });
  const page = new MutationObserver(() => { if (!field.isConnected) { page.disconnect(); gone(); } });
  page.observe(field.ownerDocument, { childList: true, subtree: true });
  signal.addEventListener("abort", () => page.disconnect(), { once: true });
  return {
    mark() { caret = field.selectionStart ?? field.value.length; draft = now(); },
    insert(text, here) {
      if (signal.aborted || !canDictateInto(field) || (!here && now() !== draft)) return false;
      const at = here ? field.selectionStart ?? field.value.length : caret, to = here ? field.selectionEnd ?? at : at;
      field.setRangeText(text, at, to, "end");
      field.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
      field.focus();
      return true;
    },
  };
}
