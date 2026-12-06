import { decodeJsonOutput } from "@prologue/sdk";

/**
 * The JSON in a model's answer that came back but is not all it was asked to be: a structure that does not check out, a reply cut off
 * by its output tokens, or one stopped for size. The answer is paid for and is not thrown away (decision 70), so its JSON is read as far
 * as it goes, in this order: the whole text (one code fence around it allowed); else the first JSON object or array in it that parses;
 * else, for a reply that ends inside one, that value closed after its last complete member (`cut`: the caller knows the end is missing).
 * Undefined when the text holds no JSON at all (the model answered in prose): the caller then keeps the text itself. What the JSON
 * means stays the caller's to check.
 */
export function readKeptJson(text: string): { value: unknown; cut?: true } | undefined {
  const whole = decodeJsonOutput(text, { allowCodeFence: true });
  if (whole.ok) return { value: whole.value };
  for (let from = text.search(/[{[]/u); from >= 0;) {
    const read = scanJson(text, from);
    if (read.value) return read.value;
    // A value cut off at the end of the text that could not be closed: nothing after it is left to try.
    if (!read.complete) return undefined;
    const next = text.slice(from + 1).search(/[{[]/u);
    from = next < 0 ? -1 : from + 1 + next;
  }
  return undefined;
}

function parsed(text: string): { value: unknown } | undefined {
  try { return { value: JSON.parse(text) as unknown }; } catch { return undefined; }
}

/** One JSON value starting at `from`: the balanced one when it ends in the text, else the cut-off one closed where it still can be. */
function scanJson(text: string, from: number): { complete: boolean; value?: { value: unknown; cut?: true } } {
  const closers: string[] = [];
  // Where the value can be cut back to and closed: after an inner opening bracket, after a closed member, before a comma. The outer
  // bracket alone is no value: a stray `{` in prose is not read as `{}`.
  const cuts: Array<{ at: number; close: string }> = [];
  const pending = () => [...closers].reverse().join("");
  let inString = false, escaped = false;
  for (let index = from; index < text.length; index++) {
    const character = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === "\"") inString = false;
      continue;
    }
    if (character === "\"") inString = true;
    else if (character === "{" || character === "[") { closers.push(character === "{" ? "}" : "]"); if (index > from) cuts.push({ at: index + 1, close: pending() }); }
    else if (character === "}" || character === "]") {
      closers.pop();
      if (!closers.length) {
        const value = parsed(text.slice(from, index + 1));
        return value ? { complete: true, value } : { complete: true };
      }
      cuts.push({ at: index + 1, close: pending() });
    } else if (character === ",") cuts.push({ at: index, close: pending() });
  }
  // Cut off: first the text as it stands with an open string closed, then back to each earlier place, latest first.
  let tail = text.slice(from);
  if (inString) tail = `${(escaped ? tail.slice(0, -1) : tail).replace(/\\u[0-9a-fA-F]{0,3}$/u, "")}"`;
  for (const attempt of [{ body: tail, close: pending() }, ...cuts.reverse().map(cut => ({ body: text.slice(from, cut.at), close: cut.close }))]) {
    const value = parsed(attempt.body.replace(/[\s,:]*$/u, "") + attempt.close);
    if (value) return { complete: false, value: { ...value, cut: true } };
  }
  return { complete: false };
}
