import type { ConnectorPullReceipt } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { homeSlot, homeTable } from "@molis-ai/molis-work-host-base";
import { canonicalJsonText, createKeyedQueue } from "@molis-ai/molis-work-plugin-sdk";

/**
 * What is pulled of one account and one kind of message, once for all that take it (S-97, 120-4): a plugin's source and the waits of the Assistant alike. What a pull
 * brought is held here in memory and nowhere else, as the provider's events, until everybody who goes on from there can have taken it.
 * Each taker keeps its own cursor. One that goes on from where a pull here began is given what came since without asking the service again. Nobody can tell which of two
 * cursors is the later one: for one that is not known here the service is asked from there and from where the others are, once, and it takes along with them from then on.
 */
export interface MessageStream {
  readonly home: string;
  readonly connection_id: string;
  readonly integration_id: string;
  readonly settings?: Readonly<Record<string, string>> | undefined;
  /** What makes the account the same one (`markerOf`): signed in anew, it is asked again at once. */
  readonly marker: string;
}
/** What another taker was told within this long is told again, and the service is not asked for it. */
const FRESH_MS = 60_000;
/** How long, and how many, events are held for who has not taken them yet. */
const HELD_MS = 24 * 3_600_000, HELD_EVENTS = 2_000;

type Pulled = ConnectorPullReceipt & { readonly result: Extract<ConnectorPullReceipt["result"], { readonly ok: true }> };
/** One pull, from where to where. */
interface Link { readonly from: string; readonly to: string; readonly receipt: Pulled; readonly at: number }
interface Held {
  /** How far everybody has got who takes along. */
  end?: string;
  links: readonly Link[];
  asked?: { readonly by: string; readonly at: number; readonly receipt: Pulled };
  /** The service said when it may be asked again, and nobody asks before. */
  limited?: { readonly marker: string; readonly until: number; readonly receipt: ConnectorPullReceipt };
}
const streams = homeSlot("connector-message-streams", () => new Map<string, Held>());
const queue = createKeyedQueue();
const mark = (cursor: unknown): string => canonicalJsonText(cursor ?? null)!;
const pulled = (receipt: ConnectorPullReceipt): receipt is Pulled => receipt.result.ok;

/** What is held from there on, one pull after the other. */
function held(links: readonly Link[], from: string): Link[] {
  const found: Link[] = [];
  for (const link of links) if (link.from === (found.at(-1)?.to ?? from)) found.push(link);
  return found;
}
/** Several pulls as the one they would have been, each event once. */
function joined(pulls: readonly Pulled[]): Pulled {
  const last = pulls.at(-1)!, seen = new Set<string>();
  return structuredClone({ ...last, result: { ...last.result, events: pulls.flatMap(({ result }) => result.events).filter(({ raw_event_id }) => !seen.has(raw_event_id) && seen.add(raw_event_id)) } });
}
function prune(links: readonly Link[], now: number): Link[] {
  const kept: Link[] = [];
  let events = 0;
  for (const link of [...links].reverse()) { events += link.receipt.result.events.length; if (now - link.at > HELD_MS || events > HELD_EVENTS && kept.length) break; kept.push(link); }
  return kept.reverse();
}

/**
 * What has come since `cursor`, for one taker (`by`). `own`: it is a first read, a rebuild or a preview, which is for that taker alone. The account was found usable for this
 * taker just before, and `pull` asks the service under its authority alone: one that loses its right has its request ended, and the next taker asks for itself.
 */
export function takeMessages({ home, connection_id, integration_id, settings, marker }: MessageStream, { cursor, by, own }: { readonly cursor: unknown; readonly by: string; readonly own?: boolean },
  pull: (cursor: unknown) => Promise<ConnectorPullReceipt>): Promise<ConnectorPullReceipt> {
  const name = canonicalJsonText([connection_id, integration_id, settings ?? {}])!;
  return queue.run(`${home}\0${name}`, async () => {
    const all = homeTable(home, streams), now = Date.now(), from = mark(cursor);
    let here = all.get(name);
    if (!here) all.set(name, here = { links: [] });
    if (here.limited && here.limited.marker === marker && now < here.limited.until) return structuredClone(here.limited.receipt);
    const asked = async (since: unknown): Promise<ConnectorPullReceipt> => {
      const receipt = await pull(since), { result } = receipt, until = !result.ok && result.failure === "rate_limited" && result.retry_after_at ? Date.parse(result.retry_after_at) : Number.NaN;
      if (Number.isNaN(until)) delete here.limited; else here.limited = { marker, until, receipt };
      return receipt;
    };
    const { end } = here;
    if (own) {
      const receipt = await asked(cursor);
      if (pulled(receipt) && !receipt.result.more && end === undefined) here.end = mark(receipt.result.cursor_after);
      return receipt;
    }
    let before: readonly Pulled[] = held(here.links, from).map(({ receipt }) => receipt);
    if (end !== undefined && from !== end && !before.length) {
      const receipt = await asked(cursor);
      if (!pulled(receipt) || receipt.result.more) return receipt;
      before = [receipt];
    } else if (here.asked && here.asked.by !== by && mark(here.asked.receipt.result.cursor_after) === (end ?? from) && !here.asked.receipt.result.more && now - here.asked.at < FRESH_MS) {
      return before.length ? joined(before) : structuredClone({ ...here.asked.receipt, result: { ...here.asked.receipt.result, events: [] } });
    }
    const start = end ?? from, receipt = await asked(start === from ? cursor : JSON.parse(start));
    // What is there for it already is no less so because the service does not answer now.
    if (!pulled(receipt)) return before.length ? joined(before) : receipt;
    const to = mark(receipt.result.cursor_after), at = Date.now(), kept = structuredClone(receipt);
    if (to !== start) here.links = prune([...here.links, { from: start, to, receipt: kept, at }], at);
    here.asked = { by, at, receipt: kept };
    here.end = to;
    return joined([...before, receipt]);
  });
}
