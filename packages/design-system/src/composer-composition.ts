/// <reference lib="dom" />
import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { compositionTail } from "./composer-rules.js";

// The head script, the loader and the editor run in separate bundles. A field
// has one observer. A mounted field leaves the slot occupied with no handoff.
const guard = Symbol.for("molis-work:composer-composition");
type Field = HTMLTextAreaElement & { [guard]?: { tail: ReturnType<typeof compositionTail>; early: AbortController } | null };

function observe(field: Field, signal: AbortSignal, tail = compositionTail()) {
  field.addEventListener("compositionstart", tail.reset, { signal });
  field.addEventListener("compositionend", event => tail.ended(event.timeStamp), { signal });
  field.addEventListener("blur", tail.reset, { signal });
  field.addEventListener("beforeinput", event => {
    if (!event.isComposing && tail.lineBreak(event)) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, { capture: true, signal });
  return tail;
}

/** Bind during capture so the field itself receives this same compositionend. */
export function firstComposition(event: CompositionEvent) {
  const field = event.target;
  if (!(field instanceof HTMLTextAreaElement) || guard in field || !field.classList.contains("mw-composer__input")) return;
  const early = new AbortController();
  const tail = observe(field, early.signal);
  (field as Field)[guard] = { tail, early };
  field.addEventListener("keydown", key => {
    if (!composing(key) && tail.enter(key)) key.preventDefault();
  }, { signal: early.signal });
}

/** A new mount takes over the field's early events, never a previous recipient's. */
export function composerComposition(field: Field, signal: AbortSignal, tail = field[guard]?.tail) {
  field[guard]?.early.abort();
  field[guard] = null;
  signal.addEventListener("abort", () => { delete field[guard]; }, { once: true });
  return observe(field, signal, tail);
}
