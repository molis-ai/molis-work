import { parse, postprocess, preprocess } from "micromark";

type Extensions = NonNullable<NonNullable<Parameters<typeof parse>[0]>["extensions"]>;
export type MarkdownEvents = ReturnType<typeof postprocess>;
type Context = MarkdownEvents[number][2];
type State = (code: number | null) => State | undefined;
type Resolver = (events: MarkdownEvents, context: Context) => MarkdownEvents;
/** The parts of a Markdown construct this wraps. The rest is handed on as it is. */
interface Construct {
  readonly name?: string;
  readonly tokenize: (this: Context, effects: Effects, ok: State, nok: State) => State;
  readonly resolveAll?: Resolver;
  readonly exit?: (this: Context, effects: Effects) => undefined;
  readonly continuation?: Construct;
}
type Given = Construct | readonly Construct[] | { readonly [code: string]: Construct | readonly Construct[] | undefined };
type Hook = (constructs: Given, ok: State, nok?: State) => State;
interface Effects { readonly attempt: Hook; readonly check: Hook; readonly interrupt: Hook; readonly consume: (code: number | null) => undefined }

/**
 * The parser reads some texts over and over: nested `- - -`, an address with a long tail of `!`, runs of `]` or of `*`. A comment's 65,536
 * characters of those keep it busy for a minute, on a plugin's only thread or in the page. An ordinary text of that length takes a tenth of a
 * second. So the clock is looked at from inside the parser, wherever it calls a construct, and past this the text is given up.
 */
const LIMIT_MS = 1_000;
/** How much more than the text itself its page may hold, and how many quotes and lists may stand in each other: each is drawn once for every one around it. */
const GROWTH = 1_000_000, DEPTH = 100;

/** The text takes far more work than its length explains. Its reader treats it as one that cannot be read. */
export class TangledMarkdownError extends Error {}

/**
 * The last texts given up, and when. A page draws its texts again at every change, and is not held up by the same one each time. After a while it
 * is tried again: the computer may only have been busy.
 */
const tangled = new Map<string, number>(), REMEMBERED = 100, FORGOTTEN_MS = 60_000;
function giveUp(source: string, why: string): never {
  tangled.delete(source);
  if (tangled.size >= REMEMBERED) tangled.delete(tangled.keys().next().value!);
  tangled.set(source, performance.now());
  throw new TangledMarkdownError(why);
}

/**
 * A paragraph's words come in as many pieces as it has marks that came to nothing, and the parser joins them one pair at a time, moving all that
 * follows each time. Asked for the first pair, this joins every later one with it: the parser then finds none left.
 */
function joinWords(this: MarkdownEvents, start: number, remove?: number, ...items: MarkdownEvents): MarkdownEvents {
  const isWords = (at: number) => this[at]?.[1].type === "data", removed = remove ?? this.length - start;
  if (items.length || removed < 2 || start < 2 || !isWords(start - 2) || !isWords(start) || isWords(start + removed)) return Array.prototype.splice.call(this, start, removed, ...items) as MarkdownEvents;
  const out = this.slice(start, start + removed);
  let to = start;
  for (let from = start + removed; from < this.length; to++, from++) {
    this[to] = this[from]!;
    if (this[from]![0] !== "enter" || !isWords(from) || !isWords(from + 2)) continue;
    // The first piece reaches to where the last one ends.
    const words = this[from]![1];
    while (isWords(from + 2)) from += 2;
    words.end = this[from]![1].end;
    this[++to] = ["exit", words, this[from]![2]];
    from += 1;
  }
  this.length = to;
  return out;
}

/** A tag of raw HTML, and the elements a page opens again in every new block until they are closed. */
const TAG = /<(\/?)([a-z][a-z0-9]*)/giu, FORMATS = new Set(["a", "b", "big", "code", "em", "font", "i", "nobr", "s", "small", "strike", "strong", "tt", "u"]);

/**
 * Whether the page would be far larger, or nested far deeper, than what is written: GitHub's rule fills every table row up to the header's width,
 * however short it is; each link through a definition repeats its address and title; and what raw HTML leaves open is opened again block after block.
 */
function outgrows(events: MarkdownEvents): boolean {
  let columns = 0, cells = 0, links = 0, longest = 0, defined = 0, depth = 0, open = 0, reopened = 0;
  for (const [kind, token, context] of events) {
    const type = token.type as string;
    if (type === "blockQuote" || type === "listOrdered" || type === "listUnordered" || type === "gfmFootnoteDefinition") { depth += kind === "enter" ? 1 : -1; if (depth > DEPTH) return true; }
    if (kind !== "enter") continue;
    switch (type) {
      case "table": columns = 0; break;
      case "tableHeader": columns += 1; break;
      case "tableRow": cells += columns; break;
      case "definition": defined = 0; break;
      case "definitionDestinationString": case "definitionTitleString": defined += token.end.offset - token.start.offset; longest = Math.max(longest, defined); break;
      case "link": case "image": links += 1; break;
      // The address is written out in the link itself.
      case "resource": links -= 1; break;
      case "paragraph": case "listItemPrefix": case "tableData": reopened += open; break;
      case "htmlText": case "htmlFlow":
        for (const [, closes, name] of context.sliceSerialize(token).matchAll(TAG)) {
          if (!FORMATS.has(name!.toLowerCase())) reopened += open; else open = Math.max(0, open + (closes ? -1 : 1));
        }
        break;
    }
  }
  return (cells + reopened) * 10 + links * longest > GROWTH;
}

/** What pairs two runs of marks looks back for the first through everything before the second. */
const PAIRS: Readonly<Record<string, string>> = { attention: "attentionSequence", strikethrough: "strikethroughSequenceTemporary" };

/**
 * GitHub-flavoured or other Markdown, read by micromark within a time it is held to. Throws `TangledMarkdownError` past it, or when the page
 * would be far larger than the text.
 */
export function parseEvents(source: string, extensions: Extensions): MarkdownEvents {
  if (performance.now() - (tangled.get(source) ?? -Infinity) < FORGOTTEN_MS) throw new TangledMarkdownError("The Markdown was given up before");
  const parser = parse({ extensions }), until = performance.now() + LIMIT_MS;
  let since = 0;
  /** `steps`: how much was done since the last look, roughly; the clock is not worth asking for every character. */
  const look = (steps: number) => {
    if ((since += steps) < 256) return;
    since = 0;
    if (performance.now() > until) giveUp(source, "The Markdown takes too long to read");
  };
  const joining = (events: MarkdownEvents) => Object.defineProperty(events, "splice", { configurable: true, writable: true,
    value(this: MarkdownEvents, ...given: Parameters<typeof joinWords>) { look(this.length); return joinWords.apply(this, given); } });

  // The parser knows its constructs by identity, so each is wrapped once.
  const wrapped = new WeakMap<object, unknown>(), timed = new WeakMap<Effects, Effects>();
  const once = <T extends object>(given: T, make: () => T): T => {
    let own = wrapped.get(given) as T | undefined;
    if (!own) { own = make(); wrapped.set(given, own); wrapped.set(own, own); }
    return own;
  };
  const time = (effects: Effects): Effects => {
    let own = timed.get(effects);
    if (!own) {
      const hook = (name: "attempt" | "check" | "interrupt"): Hook => (constructs, ok, nok) => effects[name](wrap(constructs), ok, nok);
      own = { ...effects, attempt: hook("attempt"), check: hook("check"), interrupt: hook("interrupt"), consume(code) { look(1); return effects.consume(code); } };
      timed.set(effects, own);
    }
    return own;
  };
  const wrapOne = (construct: Construct): Construct => once(construct, () => ({
    ...construct,
    // Some look through all that came before.
    tokenize(effects, ok, nok) { look(1 + this.events.length / 8); return construct.tokenize.call(this, time(effects), ok, nok); },
    ...(construct.resolveAll ? { resolveAll(events, context) {
      const type = PAIRS[construct.name ?? ""];
      look(events.length);
      joining(events);
      if (type === undefined) return construct.resolveAll!(events, context);
      // A look back that finds nothing ends at this first mark, which never opens anything: the clock is seen there. One that finds its pair
      // has what stands between resolved, which comes through here again.
      const first = { type, get _open() { look(events.length); return false; } } as unknown as MarkdownEvents[number][1];
      events.unshift(["exit", first, context]);
      const settled = construct.resolveAll!(events, context);
      settled.shift();
      return settled;
    } } : {}),
    ...(construct.exit ? { exit(effects) { return construct.exit!.call(this, time(effects)); } } : {}),
    ...(construct.continuation ? { continuation: wrapOne(construct.continuation) } : {}),
  } satisfies Construct));
  const wrap = (given: Given): Given => Array.isArray(given) ? once(given, () => given.map(wrapOne))
    : typeof (given as Construct).tokenize === "function" ? wrapOne(given as Construct)
      : once(given, () => Object.fromEntries(Object.entries(given as Record<string, Given | undefined>).map(([code, one]) => [code, one && wrap(one)])) as Given);

  const { text, string } = parser;
  parser.text = from => { const context = text(from); joining(context.events); return context; };
  parser.string = from => { const context = string(from); joining(context.events); return context; };
  const constructs = parser.constructs as unknown as Record<string, Given>;
  for (const where of ["document", "contentInitial", "flowInitial", "flow", "string", "text", "insideSpan"]) constructs[where] = wrap(constructs[where]!);
  const events = postprocess(parser.document().write(preprocess()(source, undefined, true)));
  if (outgrows(events)) giveUp(source, "The Markdown makes a page far larger or deeper than itself");
  return events;
}
