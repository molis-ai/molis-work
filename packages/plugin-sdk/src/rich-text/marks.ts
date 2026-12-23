import type { parse } from "micromark";

type SyntaxExtension = NonNullable<NonNullable<Parameters<typeof parse>[0]>["extensions"]>[number];
type State = (code: number | null) => State | undefined;
type Tokenize = (this: { readonly previous: number | null }, effects: { enter(type: string): void; consume(code: number | null): void }, ok: State, nok: State) => State;

/**
 * What can open or close something inside a line (`*`, `_`, `~`, `[`, `]`, `<!`, `<?`) costs the Markdown parser more the more of it one paragraph
 * holds: a comment's 65,536 characters of nothing else keep it busy for half a minute. Nobody writes this many in a paragraph, so past it the
 * parser stops, and its caller treats the text as something it cannot read.
 */
const MOST_MARKS = 2000;
/** An unclosed `<!` or `<?` is looked for to the paragraph's end every time, which costs the most. */
const DECLARATION = 4;
const LESS_THAN = 60, EXCLAMATION = 33, QUESTION = 63, UNDERSCORE = 95, OPEN = 91, CLOSE = 93;
const inWord = (code: number | null) => code !== null && code > 0 && /[\p{L}\p{N}]/u.test(String.fromCodePoint(code));

export class TangledMarkdownError extends Error {}

/** One parser's own count: a paragraph is one tokenizer, so another one starts from nothing. It only looks, and leaves every mark to the parser. */
export function boundedMarks(): SyntaxExtension {
  let paragraph: unknown, marks = 0;
  const tokenize: Tokenize = function (effects, _ok, nok) {
    const before = this.previous;
    const count = (cost: number) => {
      if (paragraph !== this) { paragraph = this; marks = 0; }
      marks += cost;
      if (marks > MOST_MARKS) throw new TangledMarkdownError("Too many Markdown marks in one paragraph");
    };
    return mark => {
      effects.enter("data");
      const after: State = code => {
        // `***` is read as one mark, and one the parser turns down is read again from its next character.
        if (code === mark && mark !== LESS_THAN && mark !== OPEN && mark !== CLOSE) { count(1); effects.consume(code); return after; }
        // A `_` inside a name such as `read_page` opens nothing.
        if (mark === LESS_THAN ? code === EXCLAMATION || code === QUESTION : mark !== UNDERSCORE || !inWord(before) || !inWord(code)) count(mark === LESS_THAN ? DECLARATION : 1);
        return nok(code);
      };
      effects.consume(mark);
      return after;
    };
  };
  return { text: Object.fromEntries([..."*_~[]<"].map(mark => [mark.codePointAt(0)!, { tokenize }])) } as unknown as SyntaxExtension;
}
