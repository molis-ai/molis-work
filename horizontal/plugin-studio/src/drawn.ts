/**
 * What a plugin's pages draw themselves though the workbench's component board has a part for it. Nobody asked for a look of its own unless the
 * person did, so without that these are mistakes of the team's, each said with the part to take (Skill `plugin-parts`). It reads the code as it
 * was written: a control in the page's own markup, and any style that gives something a look instead of a place.
 */
export interface StudioDrawn { readonly file: string; readonly line: number; readonly what: string; readonly take: string }

const CONTROLS: Readonly<Record<string, string>> = {
  button: "renderButton", input: "renderInput, renderCheckbox, renderSwitch, renderRadioGroup or renderNumberField", select: "renderSelect", textarea: "renderTextarea", table: "renderTable",
  dialog: "host.confirm", details: "renderCollapsible", progress: "renderProgress", meter: "renderMeter", fieldset: "renderRadioGroup or renderField",
};
const NAMES = Object.keys(CONTROLS).join("|");
/** A tag as it is written, quoted attributes whole; and one made in code. */
const TAG = new RegExp(`<(${NAMES})\\b((?:[^>"'\`]|"[^"]*"|'[^']*')*)`, "gu"), MADE = new RegExp(`createElement\\(\\s*["'\`](${NAMES})["'\`]`, "gu");
/** A field nobody sees, such as the one that opens the file picker. */
const UNSEEN = /\btype\s*=\s*["']?(?:file|hidden)\b/u;
const LOOK = /^(?:color|background(?:-.+)?|border(?!-(?:collapse|spacing)).*|box-shadow|text-shadow|font(?:-.+)?|letter-spacing|line-height|outline(?:-.+)?|text-decoration(?:-.+)?|text-transform|accent-color|fill|stroke)$/u;
/** Taking a look away, or what stands around it, is no look. */
const PLAIN = /^(?:0|none|inherit|initial|unset|revert|normal|transparent|currentcolor)(?:\s*!important)?$/iu;
const OWN_LOOK = "the parts bring their own look: keep only what places them";

const lineOf = (text: string, at: number): number => text.slice(0, at).split("\n").length;
/** The properties in a style sheet, or in one element's own style, that give a look. */
function looks(css: string): { readonly at: number; readonly names: string } | null {
  const bare = css.replace(/\/\*[\s\S]*?\*\//gu, comment => comment.replace(/[^\n]/gu, " ")), found = [...bare.matchAll(/([a-z-]+)\s*:\s*([^;{}]+?)\s*(?=[;}]|$)/giu)]
    .filter(([, name, value]) => LOOK.test(name!.toLowerCase()) && !PLAIN.test(value!));
  return found.length ? { at: found[0]!.index, names: [...new Set(found.map(([, name]) => name!.toLowerCase()))].join(", ") } : null;
}

export function drawnIn(file: string, text: string): StudioDrawn[] {
  const styled = (css: string, from: number): StudioDrawn[] => { const found = looks(css); return found ? [{ file, line: lineOf(text, from + found.at), what: found.names, take: OWN_LOOK }] : []; };
  if (file.endsWith(".css")) return styled(text, 0);
  const controls = [...text.matchAll(TAG)].filter(([, , attrs]) => !/\bmw-/u.test(attrs!) && !UNSEEN.test(attrs!)).concat([...text.matchAll(MADE)]);
  return [
    ...controls.map(({ 0: whole, 1: name, index }) => ({ file, line: lineOf(text, index), what: whole.startsWith("<") ? `<${name}>` : `createElement("${name}")`, take: CONTROLS[name!]! })),
    ...[...text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gu)].flatMap(({ 0: whole, 1: css, index }) => styled(css!, index + whole.indexOf(">") + 1)),
    ...[...text.matchAll(/\bstyle="([^"]*)"/gu)].flatMap(({ 1: css, index }) => styled(css!, index)),
  ].sort((a, b) => a.line - b.line);
}
