import { parse, postprocess, preprocess } from "micromark";

type Extensions = NonNullable<NonNullable<Parameters<typeof parse>[0]>["extensions"]>;
export type MarkdownEvents = ReturnType<typeof postprocess>;
type Token = MarkdownEvents[number][1] & { readonly _open?: boolean; readonly _close?: boolean; readonly _balanced?: boolean; readonly _gfmAutolinkLiteralWalkedInto?: boolean };
type Context = MarkdownEvents[number][2];
type State = (code: number | null) => State | undefined;
type Resolver = (events: MarkdownEvents, context: Context) => MarkdownEvents;
/** The parts of a Markdown construct this wraps. The rest is handed on as it is. */
interface Construct {
  readonly name?: string;
  readonly tokenize: (this: Context, effects: Effects, ok: State, nok: State) => State;
  readonly resolveAll?: Resolver;
  readonly resolveTo?: Resolver;
  readonly exit?: (this: Context, effects: Effects) => undefined;
  readonly continuation?: Construct;
}
type Given = Construct | readonly Construct[] | { readonly [code: string]: Construct | readonly Construct[] | undefined };
type Hook = (constructs: Given, ok: State, nok?: State) => State;
interface Effects { readonly attempt: Hook; readonly check: Hook; readonly interrupt: Hook; readonly consume: (code: number | null) => undefined }

/**
 * The parser reads some texts over and over: nested `- - -`, an address with a long tail of `!`, a run of `]`, and a table's header can make every
 * short row wide. A comment's 65,536 characters of those keep it busy for a minute, on a plugin's only thread or in the page. So the work is
 * counted as it is done, and past this much of it, for a start and for each character, the text is given up. One unit is about 30 ns. A long log,
 * a big list or a full table stays well under it.
 */
const WORK = { least: 1_000_000, character: 30 } as const;

/** The text takes far more work than its length explains. Its reader treats it as one that cannot be read. */
export class TangledMarkdownError extends Error {}

/** How far back the parser looks for an open `[`: for what a `]` closes, and before an address written out, which goes no further than a place it has looked back from. */
function toOpenLabel(events: MarkdownEvents, address: boolean): number {
  let at = events.length;
  while (at--) {
    const token: Token = events[at]![1];
    if ((token.type === "labelImage" || token.type === "labelLink") && !token._balanced || address && token._gfmAutolinkLiteralWalkedInto) break;
  }
  return events.length - at;
}

/** What pairing `*`, `_` and `~~` will take: how far back each closing run looks for its opening one, by the parser's own rule for what pairs. */
function spendOnPairs(events: MarkdownEvents, context: Context, spend: (work: number) => void): void {
  const paired = new Set<Token>();
  for (let close = 0; close < events.length; close++) {
    const [kind, closing]: readonly [string, Token, Context] = events[close]!, attention = closing.type === "attentionSequence";
    if (kind !== "enter" || !closing._close || !attention && (closing.type as string) !== "strikethroughSequenceTemporary") continue;
    const mark = context.sliceSerialize(closing);
    let open = close, steps = 0;
    while (open--) {
      steps += 1;
      const [end, opening]: readonly [string, Token, Context] = events[open]!;
      if (end !== "exit" || opening.type !== closing.type || !opening._open || paired.has(opening)) continue;
      steps += 8;
      const size = opening.end.offset - opening.start.offset;
      if (attention ? context.sliceSerialize(opening)[0] !== mark[0] || (opening._close || closing._open) && mark.length % 3 && !((size + mark.length) % 3) : size !== mark.length) continue;
      paired.add(opening).add(closing);
      // At most two marks go at a time, the way between them is walked again, and each time adds to the list of events and moves the rest of it.
      const times = Math.ceil(Math.min(size, mark.length) / 2);
      steps = (steps + 4 * times + events.length / 128) * times;
      break;
    }
    spend(steps / 12);
  }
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

/** How many tokens are open at the end of a list of events that grows and is cut back at its end. Each event is counted once. */
function openCounter(): (events: MarkdownEvents) => number {
  const counted: MarkdownEvents = [], open: number[] = [];
  return events => {
    let same = Math.min(counted.length, events.length);
    while (same && counted[same - 1] !== events[same - 1]) same--;
    counted.length = open.length = same;
    for (let at = same; at < events.length; at++) { counted.push(events[at]!); open.push((open[at - 1] ?? 0) + (events[at]![0] === "enter" ? 1 : -1)); }
    return open.at(-1) ?? 0;
  };
}

/** What drawing the tables takes: GitHub's rule fills every row up to the header's width, however short it is written. */
function spendOnTables(events: MarkdownEvents, spend: (work: number) => void): void {
  let columns = 0;
  for (const [kind, token] of events) {
    if (kind !== "enter") continue;
    const type = token.type as string;
    if (type === "table") columns = 0;
    else if (type === "tableHeader") columns += 1;
    else if (type === "tableRow") spend(columns * 50);
  }
}

/** GitHub-flavoured or other Markdown, read by micromark with a bound on the work. Throws `TangledMarkdownError` past it. */
export function parseEvents(source: string, extensions: Extensions): MarkdownEvents {
  const parser = parse({ extensions }), most = WORK.least + WORK.character * source.length;
  let work = 0;
  const spend = (more: number) => { work += more; if (work > most) throw new TangledMarkdownError("The Markdown takes too much work to read"); };

  // The parser knows its constructs by identity, so each is wrapped once.
  const wrapped = new WeakMap<object, unknown>(), metered = new WeakMap<Effects, Effects>();
  const once = <T extends object>(given: T, make: () => T): T => {
    let own = wrapped.get(given) as T | undefined;
    if (!own) { own = make(); wrapped.set(given, own); wrapped.set(own, own); }
    return own;
  };
  const meter = (effects: Effects): Effects => {
    let own = metered.get(effects);
    if (!own) {
      const hook = (name: "attempt" | "check" | "interrupt"): Hook => (constructs, ok, nok) => effects[name](wrap(constructs), ok, nok);
      own = { ...effects, attempt: hook("attempt"), check: hook("check"), interrupt: hook("interrupt"), consume(code) { spend(1); return effects.consume(code); } };
      metered.set(effects, own);
    }
    return own;
  };
  const openIn = openCounter();
  const wrapOne = (construct: Construct, where?: string): Construct => once(construct, () => ({
    ...construct,
    tokenize(effects, ok, nok) {
      // Every quote and list a line stands in is copied before one more is tried.
      spend(1 + (where === "document" ? openIn(this.events) / 8 : 0));
      // The space at a line's end is cut from the paragraph, and the events after it move.
      if (where === "text" && construct.name === "lineEnding" && (this.previous === 32 || this.previous === -1 || this.previous === -2)) spend(this.events.length / 64);
      // A line that goes on a quote without its `>` has the lines before it looked through again.
      if (where === "flow") { const { line } = this.now(); if (this.parser.lazy[line]) spend(line / 2); }
      // A `]` is tried twice, as a link's end and as a footnote's.
      const address = construct.name?.endsWith("Autolink") ?? false;
      if (address || construct.name === "labelEnd") spend(toOpenLabel(this.events, address) / (address ? 12 : 6));
      return construct.tokenize.call(this, meter(effects), ok, nok);
    },
    ...(construct.resolveAll ? { resolveAll(events, context) { spendOnPairs(events, context, spend); return construct.resolveAll!(events, context); } } : {}),
    // An underlined heading has the whole list of events written anew.
    ...(construct.name === "setextUnderline" && construct.resolveTo ? { resolveTo(events, context) { spend(events.length / 4); return construct.resolveTo!(events, context); } } : {}),
    ...(construct.exit ? { exit(effects) { return construct.exit!.call(this, meter(effects)); } } : {}),
    ...(construct.continuation ? { continuation: wrapOne(construct.continuation, where) } : {}),
  } satisfies Construct));
  const wrap = (given: Given, where?: string): Given => Array.isArray(given) ? once(given, () => given.map((one: Construct) => wrapOne(one, where)))
    : typeof (given as Construct).tokenize === "function" ? wrapOne(given as Construct, where)
      : once(given, () => Object.fromEntries(Object.entries(given as Record<string, Given | undefined>).map(([code, one]) => [code, one && wrap(one, where)])) as Given);

  const { text } = parser;
  parser.text = from => { const context = text(from); Object.defineProperty(context.events, "splice", { value: joinWords, configurable: true, writable: true }); return context; };
  const constructs = parser.constructs as unknown as Record<string, Given>;
  for (const where of ["document", "contentInitial", "flowInitial", "flow", "string", "text"]) constructs[where] = wrap(constructs[where]!, where);
  const events = postprocess(parser.document().write(preprocess()(source, undefined, true)));
  spendOnTables(events, spend);
  return events;
}
