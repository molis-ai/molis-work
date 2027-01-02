import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { asList, asRecord, bearer, CatalogLiveError, nestedText, text, type CatalogAuthContext, type CatalogHttp, type CatalogThings } from "../../http.js";
import { get, item, unixTime } from "../../catalog-entry.js";

/**
 * What of Slack can be waited for (S-97): new messages in one conversation, replies in one thread, and what is written to the person, which is a direct message or one that
 * mentions them. What the account wrote itself is none of it, nor that somebody came or went.
 */
export const SLACK_CHANNEL = "slack_channel", SLACK_THREAD = "slack_thread", SLACK_MESSAGE = "slack_message";
type Row = Record<string, unknown>;
const CHANNEL = "[CG][A-Z0-9]{1,31}", TS = "\\d{1,12}\\.\\d{1,6}";
/** Only what is written to the person may be in a direct message: the account was granted no more than channels and groups for the others. */
const NAMES = { [SLACK_CHANNEL]: new RegExp(`^(${CHANNEL})$`, "u"), [SLACK_THREAD]: new RegExp(`^(${CHANNEL})/(${TS})$`, "u"), [SLACK_MESSAGE]: new RegExp(`^([CDG][A-Z0-9]{1,31})/(${TS})$`, "u") };
/** The conversation, and the message in it, that a name says; none where it is no such name. */
export function placeOf(kind: keyof typeof NAMES, name: string): { channel: string; ts: string } | undefined {
  const [, channel, ts = ""] = NAMES[kind].exec(name) ?? [];
  return channel ? { channel, ts } : undefined;
}
/** Somebody said something, and not Slack that somebody joined or that a topic is another one. */
const SPOKEN = new Set(["", "bot_message", "file_share", "me_message", "thread_broadcast"]);
export const isSaid = (row: { readonly subtype?: unknown }): boolean => SPOKEN.has(text(row.subtype));
const API = "https://slack.com/api/", PAGE = "100", PAGES_MOST = 5;
/** Slack lets an account search some twenty times a minute, and a search goes no further than a hundred pages. A message may be found only a while after it was written. */
const SEARCHES_MOST = 2, SEARCH_PAGES = 100, LATE_S = 3_600;

/** Who the account is there: what it wrote is no news to it. That is the bot where a bot signed in, and nobody says whose bot it is. */
const ownerOf = async (ctx: CatalogAuthContext, http: CatalogHttp): Promise<string> => text(asRecord((await http.json(get(`${API}auth.test`, bearer(ctx)))).json)?.user_id);
const later = (one: string, than: string): boolean => Number(one) > Number(than);
const stampOf = (at: number): string => (at / 1_000).toFixed(6);

interface Cursor {
  /** Whose messages are no news. */
  readonly own: string;
  /** The latest that was there, or when Slack was last asked. */
  readonly ts: string;
  /** What was not read yet of what came after that: before which of a channel's messages it goes on, and the latest of them all; or which search goes on at which page, and when the first was asked. */
  readonly left?: { readonly before: string; readonly latest: string } | { readonly search: number; readonly page: number; readonly asked: string };
}
const readCursor = (value: unknown): Cursor | undefined => isRecord(value) && typeof value.own === "string" && typeof value.ts === "string" ? value as unknown as Cursor : undefined;

/**
 * What was said in that conversation or thread after then, and before `latest`. Slack begins with the latest of a channel, which is read on until somebody else is found to have said something, and
 * with the earliest of a thread. `more`: it was not read to its end. Nothing where there is no such thing.
 */
async function saidIn(ctx: CatalogAuthContext, http: CatalogHttp, kind: typeof SLACK_CHANNEL | typeof SLACK_THREAD, { channel, ts }: { channel: string; ts: string }, { oldest, latest }: { oldest: string; latest?: string }, news: (row: Row) => boolean, known: boolean): Promise<{ rows: Row[]; more: boolean } | undefined> {
  const thread = kind === SLACK_THREAD, rows: Row[] = [];
  for (let position = "", page = 0; page < PAGES_MOST; page += 1) {
    const url = `${API}${thread ? "conversations.replies" : "conversations.history"}?${new URLSearchParams({ channel, ...(thread ? { ts } : {}), oldest, ...(latest === undefined ? {} : { latest }), limit: PAGE, ...(position ? { cursor: position } : {}) })}`;
    let json: Row | null;
    try { json = asRecord((await http.json(get(url, bearer(ctx)))).json); }
    catch (error) {
      const code = error instanceof CatalogLiveError ? error.code : undefined;
      if (code === "thread_not_found" || code === "channel_not_found" && !known) return undefined;
      // A bot has to be in the channel. Slack also says of one the account is not shown any more that there is none: that is for the person to see to.
      if (code === "not_in_channel" || code === "channel_not_found") throw new CatalogLiveError("needs_auth", undefined, "The account is not shown this conversation", undefined, undefined, code);
      throw error;
    }
    rows.push(...asList(json?.messages).filter(isRecord));
    position = json?.has_more === true ? nestedText(json, ["response_metadata", "next_cursor"]) : "";
    if (!position || thread || rows.some(news)) return { rows, more: thread && !!position };
  }
  return { rows, more: true };
}

export const slackThings: CatalogThings = {
  messages: [{ kind: SLACK_CHANNEL, icon: "message", target: true }, { kind: SLACK_THREAD, icon: "message", target: true }, { kind: SLACK_MESSAGE, icon: "message", settings: { kind: SLACK_MESSAGE } }],
  async read(ctx, http, { cursor, since, settings, now }) {
    const before = readCursor(cursor), own = before?.own ?? await ownerOf(ctx, http), from = before?.ts ?? stampOf(Date.parse(since));
    if (settings.kind === SLACK_MESSAGE) return toThePerson(ctx, http, { own, ts: from, ...(before?.left ? { left: before.left } : {}) }, now);
    const kind = settings.kind === SLACK_THREAD ? SLACK_THREAD : SLACK_CHANNEL, name = String(settings.target ?? ""), place = placeOf(kind, name);
    // No such name leads anywhere: Slack is not asked.
    if (!place) throw new CatalogLiveError("configuration");
    // A thread comes with the message it began with, whenever that was.
    const isNews = (row: Row) => later(text(row.ts), from) && isSaid(row) && text(row.user) !== own && text(row.ts) !== place.ts;
    const left = before?.left && "before" in before.left ? before.left : undefined;
    const said = await saidIn(ctx, http, kind, place, { oldest: from, ...(left ? { latest: left.before } : {}) }, isNews, !!before);
    if (!said) return { items: [item({ externalId: `slack-${name}`, title: name, occurredAt: now.toISOString(), message: { kind, id: name, what: "gone", revision: "gone" } })], cursor: { own, ts: from } satisfies Cursor };
    const stamps = said.rows.map(row => text(row.ts)), ts = [left?.latest ?? from, ...stamps].reduce((one, other) => later(other, one) ? other : one);
    const latest = said.rows.filter(isNews).map(row => text(row.ts)).sort((a, b) => Number(a) - Number(b)).at(-1);
    return { items: latest === undefined ? [] : [item({ externalId: `slack-${name}`, title: name, occurredAt: unixTime(latest, 1_000) ?? now.toISOString(), message: { kind, id: name, revision: latest } })], more: said.more,
      // So much came in that nobody else said that what somebody did say is further back: it is looked for from there, and what was read by then is not read again.
      cursor: (said.more && kind === SLACK_CHANNEL ? { own, ts: from, left: { before: stamps.reduce((one, other) => later(one, other) ? other : one), latest: ts } } : { own, ts }) satisfies Cursor };
  },
};

/**
 * Direct messages to the person, and messages that mention them, as Slack's search finds them: newest first, back to a while before it was last asked. It goes on page by page: what came meanwhile
 * moves the others to later pages, so that none is passed over. It stands elsewhere each time, so that who takes along is told what came between two places.
 */
async function toThePerson(ctx: CatalogAuthContext, http: CatalogHttp, { own, ts, left }: Cursor, now: Date): ReturnType<CatalogThings["read"]> {
  const found = new Map<string, Row>(), back_to = Number(ts) - LATE_S, searches = ["to:me", `<@${own}>`];
  // Begun too long ago, what came since would be heard of only after all of it, and too late to count: it begins anew.
  let { search, page, asked } = left && "search" in left && now.getTime() / 1_000 - Number(left.asked) < LATE_S ? left : { search: 0, page: 1, asked: stampOf(now.getTime()) };
  for (let times = 0; times < SEARCHES_MOST && search < searches.length; times += 1) {
    const { json } = await http.json(get(`${API}search.messages?${new URLSearchParams({ query: searches[search]!, sort: "timestamp", sort_dir: "desc", count: PAGE, page: String(page) })}`, bearer(ctx)));
    const messages = asRecord(asRecord(json)?.messages), rows = asList(messages?.matches).filter(isRecord);
    for (const row of rows) { const channel = nestedText(asRecord(row.channel), ["id"]); if (channel && text(row.ts) && text(row.user) !== own) found.set(`${channel}/${text(row.ts)}`, row); }
    const over = !rows.length || rows.some(row => Number(text(row.ts)) < back_to) || page >= Math.min(SEARCH_PAGES, Number(nestedText(messages, ["paging", "pages"]) || 1));
    [search, page] = over ? [search + 1, 1] : [search, page + 1];
  }
  const more = search < searches.length;
  return { items: [...found].map(([id, row]) => item({ externalId: `slack-${id}`, title: id, url: text(row.permalink) || undefined, occurredAt: unixTime(row.ts, 1_000), message: { kind: SLACK_MESSAGE, id, revision: text(row.ts), what: "made", listed: true } })),
    cursor: (more ? { own, ts, left: { search, page, asked } } : { own, ts: asked }) satisfies Cursor, more };
}
