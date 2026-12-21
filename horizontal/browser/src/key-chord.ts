import { browserErrors } from "./errors.js";

/**
 * The one place that turns the assistant's key names into a CDP key stroke: "Enter", "Control+Shift+A", "Ctrl++", "/",
 * or the parts as separate entries (`["Control", "v"]`). Printable keys follow the US layout, like CDP's own key table.
 */
export interface KeyStroke { readonly key: string; readonly code: string; readonly keyCode: number; readonly text?: string }
export interface KeyChord { readonly stroke: KeyStroke; readonly modifiers: number; readonly label: string }

/** CDP `Input.dispatchKeyEvent` modifier bits. */
export const KEY_MODIFIER = { alt: 1, control: 2, meta: 4, shift: 8 } as const;

const MODIFIERS: ReadonlyMap<string, { readonly bit: number; readonly stroke: KeyStroke }> = (() => {
  const alt = { bit: KEY_MODIFIER.alt, stroke: { key: "Alt", code: "AltLeft", keyCode: 18 } };
  const control = { bit: KEY_MODIFIER.control, stroke: { key: "Control", code: "ControlLeft", keyCode: 17 } };
  const meta = { bit: KEY_MODIFIER.meta, stroke: { key: "Meta", code: "MetaLeft", keyCode: 91 } };
  const shift = { bit: KEY_MODIFIER.shift, stroke: { key: "Shift", code: "ShiftLeft", keyCode: 16 } };
  return new Map(Object.entries({ alt, option: alt, control, ctrl: control, meta, cmd: meta, command: meta, shift }));
})();

const NAMED: ReadonlyMap<string, KeyStroke> = (() => {
  const named = (key: string, keyCode: number, text?: string, code = key): KeyStroke => ({ key, code, keyCode, ...(text === undefined ? {} : { text }) });
  const escape = named("Escape", 27), del = named("Delete", 46);
  return new Map(Object.entries({
    enter: named("Enter", 13, "\r"), tab: named("Tab", 9), escape, esc: escape, backspace: named("Backspace", 8), delete: del,
    insert: named("Insert", 45), space: named(" ", 32, " ", "Space"), home: named("Home", 36), end: named("End", 35),
    pageup: named("PageUp", 33), pagedown: named("PageDown", 34), arrowup: named("ArrowUp", 38), arrowdown: named("ArrowDown", 40),
    arrowleft: named("ArrowLeft", 37), arrowright: named("ArrowRight", 39),
  }));
})();

/** Each printable key once: its code, virtual key code, and the character it gives without and with Shift. */
const PRINTABLE: Map<string, { readonly code: string; readonly keyCode: number; readonly plain: string; readonly shifted: string }> = (() => {
  const rows: (readonly [string, number, string, string])[] = [
    ["Backquote", 192, "`", "~"], ["Minus", 189, "-", "_"], ["Equal", 187, "=", "+"], ["BracketLeft", 219, "[", "{"],
    ["BracketRight", 221, "]", "}"], ["Backslash", 220, "\\", "|"], ["Semicolon", 186, ";", ":"], ["Quote", 222, "'", "\""],
    ["Comma", 188, ",", "<"], ["Period", 190, ".", ">"], ["Slash", 191, "/", "?"],
  ];
  [..."0123456789"].forEach((digit, index) => rows.push([`Digit${digit}`, 48 + index, digit, ")!@#$%^&*("[index]!]));
  for (let at = 0; at < 26; at++) {
    const lower = String.fromCharCode(97 + at), upper = lower.toUpperCase();
    rows.push([`Key${upper}`, 65 + at, lower, upper]);
  }
  const table = new Map<string, { code: string; keyCode: number; plain: string; shifted: string }>();
  for (const [code, keyCode, plain, shifted] of rows) {
    const entry = { code, keyCode, plain, shifted };
    table.set(plain, entry);
    table.set(shifted, entry);
  }
  return table;
})();

const unknown = (name: string) => browserErrors.load_failed("Unrecognized browser key", { key: "workbench.browser.error.unknown-key", args: { name } });

/** "Ctrl++" is Control and the plus key; a separator with nothing after it is not a key. */
function partsOf(entry: string): string[] {
  if (entry === " ") return ["Space"];
  const parts: string[] = [];
  for (let rest = entry.trim(); rest;) {
    const at = rest.indexOf("+", 1);
    const part = (at < 0 ? rest : rest.slice(0, at)).trim();
    if (!part) throw unknown(entry);
    parts.push(part);
    if (at < 0) break;
    rest = rest.slice(at + 1);
    if (!rest.trim()) throw unknown(entry);
  }
  return parts;
}

function strokeOf(name: string, modifiers: number): { stroke: KeyStroke; modifiers: number } {
  const lower = name.toLowerCase();
  const known = NAMED.get(lower) ?? MODIFIERS.get(lower)?.stroke;
  if (known) return { stroke: known, modifiers };
  const printable = [...name].length === 1 ? PRINTABLE.get(name) : undefined;
  if (printable) {
    // A letter's case comes from Shift; any other shifted character ("!", "?") is typed with Shift held.
    const letter = /^[a-z]$/u.test(printable.plain);
    const shifted = (modifiers & KEY_MODIFIER.shift) !== 0 || !letter && name === printable.shifted;
    const character = shifted ? printable.shifted : printable.plain;
    return { stroke: { key: character, code: printable.code, keyCode: printable.keyCode, text: character }, modifiers: shifted ? modifiers | KEY_MODIFIER.shift : modifiers };
  }
  const fn = /^f([1-9]|1[0-2])$/u.exec(lower);
  if (fn) return { stroke: { key: `F${fn[1]}`, code: `F${fn[1]}`, keyCode: 111 + Number(fn[1]) }, modifiers };
  throw unknown(name);
}

/** One key, with any modifiers held. A lone modifier presses that modifier. */
export function parseKeyChord(entries: readonly string[]): KeyChord {
  const parts = entries.flatMap(partsOf);
  if (!parts.length) throw unknown("");
  let held = 0;
  const main: string[] = [];
  for (const part of parts) {
    const modifier = MODIFIERS.get(part.toLowerCase());
    if (modifier) held |= modifier.bit; else main.push(part);
  }
  if (main.length > 1) throw browserErrors.load_failed("Key chord has multiple non-modifier keys", { key: "workbench.browser.error.one-key" });
  const { stroke, modifiers } = strokeOf(main[0] ?? parts.at(-1)!, held);
  return { stroke, modifiers, label: parts.join(" + ") };
}
