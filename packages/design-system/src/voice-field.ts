/// <reference lib="dom" />

/** A text field as dictation writes to it: a mark that moves whenever its words do, and the words put in as if typed. */
export function voiceField(field: HTMLTextAreaElement | HTMLInputElement, signal: AbortSignal) {
  const caret = field.selectionStart ?? field.value.length;
  let edits = 0;
  field.addEventListener("input", () => { edits++; }, { signal });
  return {
    draft: () => `${edits}:${field.value}`,
    insert(text: string, here: boolean) {
      const at = here ? field.selectionStart ?? field.value.length : Math.min(caret, field.value.length), to = here ? field.selectionEnd ?? at : at;
      field.setRangeText(text, at, to, "end");
      field.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
      field.focus();
    },
  };
}
