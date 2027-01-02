import type { ConnectorPullReceipt } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { homeSlot, homeTable } from "@molis-ai/molis-work-host-base";
import { canonicalJsonText, createKeyedQueue } from "@molis-ai/molis-work-plugin-sdk";
import { subscribeConnectorChanges } from "./store-lifecycle.js";

/**
 * What is pulled of one account and one kind of message, once for all that take it (S-97, 120-4): a plugin's source and the waits of the Assistant alike. Each taker keeps
 * its own cursor. What a pull brought is held here in memory and nowhere else, as the provider's events: for an hour, and for those of the others who have not got that far
 * for a day at most, and never more than so many. Whose place is not held is asked for from there. It is gone once the account is let go of or signed in anew.
 */
export interface MessageStream {
  readonly home: string;
  readonly connection_id: string;
  readonly integration_id: string;
  readonly settings?: Readonly<Record<string, string>> | undefined;
  /** What makes the account the same one (`markerOf`): signed in anew, it may be somebody else's. */
  readonly marker: string;
}
/** What another taker was told within this long is told again, and the service is not asked for it. */
const FRESH_MS = 60_000;
const HELD_MS = 3_600_000, HELD_FOR_ONE_MS = 24 * 3_600_000, HELD_EVENTS = 2_000;

type Pulled = ConnectorPullReceipt & { readonly result: Extract<ConnectorPullReceipt["result"], { readonly ok: true }> };
interface Held {
  readonly marker: string;
  /** How far those who take along have got. */
  end?: string;
  /** What each pull brought since, one after the other, by where it began; the last one led to `end`. */
  links: readonly { readonly from: string; readonly receipt: Pulled; readonly at: number }[];
  /** How far each of them was told, and when. `more`: in the middle of what it reads. */
  readonly takers: Map<string, { readonly mark: string; readonly at: number; readonly more?: true }>;
  asked?: { readonly by: string; readonly at: number; readonly receipt: Pulled };
  /** The service said when it may be asked again, and nobody asks before. */
  limited?: { readonly until: number; readonly receipt: ConnectorPullReceipt };
}
const streams = homeSlot("connector-message-streams", home => {
  const of = new Map<string, Held>();
  return { of, unsubscribe: subscribeConnectorChanges(home, id => { for (const name of [...of.keys()]) if ((JSON.parse(name) as string[])[0] === id) of.delete(name); }) };
}, { release: entry => entry.unsubscribe() });
const queue = createKeyedQueue();
const mark = (cursor: unknown): string => canonicalJsonText(cursor ?? null)!;
const pulled = (receipt: ConnectorPullReceipt): receipt is Pulled => receipt.result.ok;

/** Several pulls as the one they would have been, each event once. The same item says something else where it stands otherwise by now. */
function joined(pulls: readonly Pulled[]): Pulled {
  const last = pulls.at(-1)!, seen = new Set<string>();
  return structuredClone({ ...last, result: { ...last.result, events: pulls.flatMap(({ result }) => result.events).filter(({ raw_event_id, message }) => { const said = JSON.stringify([raw_event_id, message?.revision, message?.state, message?.what]); return !seen.has(said) && seen.add(said); }) } });
}
/** What is held for who stands there. A place that was come back to is where it was last. */
const since = ({ end, links }: Held, from: string) => { const at = from === end ? -1 : links.map(link => link.from).lastIndexOf(from); return at < 0 ? [] : links.slice(at); };
/** Lets go of what nobody has to be told any more, and of who did not come for a day. */
function prune(here: Held, now: number): void {
  for (const [by, { at }] of here.takers) if (now - at > HELD_FOR_ONE_MS) here.takers.delete(by);
  const first = here.links.length - Math.max(0, ...[...here.takers.values()].map(taker => since(here, taker.mark).length));
  const from = here.links.findIndex(({ at }, n) => now - at <= (n >= first ? HELD_FOR_ONE_MS : HELD_MS) && here.links.slice(n).reduce((sum, { receipt }) => sum + receipt.result.events.length, 0) <= HELD_EVENTS);
  here.links = from < 0 ? [] : here.links.slice(from);
}

/**
 * What has come since `cursor`, for one taker (`by`). `own`: it is a first read, a rebuild or a preview, which is for that taker alone, and nobody waits for it. The account was found usable for this
 * taker just before, and `pull` asks the service under its authority alone: one that loses its right has its request ended, and the next taker asks for itself.
 */
export function takeMessages({ home, connection_id, integration_id, settings, marker }: MessageStream, { cursor, by, own }: { readonly cursor: unknown; readonly by: string; readonly own?: boolean },
  pull: (cursor: unknown) => Promise<ConnectorPullReceipt>): Promise<ConnectorPullReceipt> {
  const name = canonicalJsonText([connection_id, integration_id, settings ?? {}])!, all = homeTable(home, streams).of;
  const held = (now: number): Held => {
    for (const [other, one] of all) { prune(one, now); if (!one.takers.size && other !== name && !(one.limited && now < one.limited.until)) all.delete(other); }
    let here = all.get(name);
    if (here?.marker !== marker) all.set(name, here = { marker, links: [], takers: new Map() });
    return here;
  };
  const not_yet = ({ limited }: Held): ConnectorPullReceipt | undefined => limited && Date.now() < limited.until ? structuredClone(limited.receipt) : undefined;
  const asking = async (here: Held, at: unknown): Promise<ConnectorPullReceipt> => {
    const before = here.limited, receipt = await pull(at), { result } = receipt, until = !result.ok && result.failure === "rate_limited" && result.retry_after_at ? Date.parse(result.retry_after_at) : Number.NaN;
    // One that came while this was asked is not over by its answer.
    if (!Number.isNaN(until)) here.limited = { until, receipt }; else if (here.limited === before) delete here.limited;
    return receipt;
  };
  const tellsTo = (here: Held, receipt: ConnectorPullReceipt): ConnectorPullReceipt => {
    if (pulled(receipt)) { here.takers.set(by, { mark: mark(receipt.result.cursor_after), at: Date.now(), ...(receipt.result.more ? { more: true } : {}) }); prune(here, Date.now()); }
    return receipt;
  };
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => queue.run(`${home}\0${name}`, work);
  if (own) return (async () => {
    const before = held(Date.now()), receipt = not_yet(before) ?? await asking(before, cursor);
    // Written down in turn, for which nobody waits either: what this taker asks next comes after it.
    void inTurn(async () => {
      // Signed in anew, or let go of, meanwhile: it says nothing of what is there now.
      if (all.get(name) !== before) return;
      const to = pulled(receipt) && !receipt.result.more ? mark(receipt.result.cursor_after) : undefined;
      // It stands as it did before something that is held: that was before this one began, and is none of its business.
      if (to !== undefined && (before.end === undefined || since(before, to).length)) { before.end = to; before.links = []; delete before.asked; }
      tellsTo(before, receipt);
    });
    return receipt;
  })();
  return inTurn(async () => {
    const now = Date.now(), from = mark(cursor), here = held(now), refused = not_yet(here);
    if (refused) return refused;
    const ask = (at: unknown) => asking(here, at), told = (receipt: ConnectorPullReceipt) => tellsTo(here, receipt);
    /** Goes on from where those who take along have got. */
    const go = async (start: string, at: unknown): Promise<ConnectorPullReceipt> => {
      const receipt = await ask(at), { result } = receipt;
      if (pulled(receipt)) {
        const to = mark(receipt.result.cursor_after), kept = structuredClone(receipt), came = Date.now();
        if (to !== start) here.links = [...here.links, { from: start, receipt: kept, at: came }];
        here.end = to;
        here.asked = { by, at: came, receipt: kept };
      } else if (!result.ok && result.failure === "stale_history") { delete here.end; delete here.asked; here.links = []; }
      return receipt;
    };
    const { end, asked } = here, lately = asked && !asked.receipt.result.more && now - asked.at < FRESH_MS ? asked : undefined;
    if (end !== undefined && from !== end && !here.links.some(link => link.from === from)) {
      // It is in the middle of what it reads for itself, or may be: with a service that begins with the latest, what the others have got since is in none of what is left. It goes to where they are
      // once it has read a whole from its own place.
      const before = here.takers.get(by);
      if (before?.mark !== from || before.more) return told(await ask(cursor));
      // Nobody can tell which of two places is the later one: it is told what came since its own, and goes on from where the others are. They are asked for first, so that
      // what comes between the two requests is told twice rather than not at all.
      const ahead = lately ? lately.receipt : await go(end, JSON.parse(end));
      if (!pulled(ahead) && here.limited) return ahead;
      const receipt = await ask(cursor);
      if (!pulled(receipt) || receipt.result.more || pulled(ahead) && ahead.result.more) return told(receipt);
      if (!pulled(ahead)) { here.end ??= mark(receipt.result.cursor_after); return told(receipt); }
      return told({ ...receipt, result: { ...receipt.result, cursor_after: structuredClone(ahead.result.cursor_after) } });
    }
    const kept = since(here, from).map(({ receipt }) => receipt);
    if (lately && lately.by !== by) return told(kept.length ? joined(kept) : structuredClone({ ...lately.receipt, result: { ...lately.receipt.result, events: [] } }));
    const receipt = await go(end ?? from, end === undefined || end === from ? cursor : JSON.parse(end));
    // What is there for it already is no less so because the service does not answer now.
    return told(pulled(receipt) ? joined([...kept, receipt]) : kept.length ? joined(kept) : receipt);
  });
}
