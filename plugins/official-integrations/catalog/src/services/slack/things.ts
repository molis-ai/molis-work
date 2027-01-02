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

/** Who the account is there: what it wrote is no news to it. That is the bot where a bot signed in, and nobody says whose bot it is. */
const ownerOf = async (ctx: CatalogAuthContext, http: CatalogHttp): Promise<string> => text(asRecord((await http.json(get(`${API}auth.test`, bearer(ctx)))).json)?.user_id);
const later = (one: string, than: string): boolean => Number(one) > Number(than);
const stampOf = (at: number): string => (at / 1_000).toFixed(6);

interface Cursor { /** Whose messages are no news. */ readonly own: string; /** The latest that was there, or when Slack was last asked. */ readonly ts: string }
const readCursor = (value: unknown): Cursor | undefined => isRecord(value) && typeof value.own === "string" && typeof value.ts === "string" ? value as unknown as Cursor : undefined;

/**
 * What was said in that conversation or thread after then. Slack begins with the latest of a channel, which is read on until somebody else is found to have said something, and with the earliest
 * of a thread, which is gone on with the next time. Nothing where there is no such thing.
 */
async function saidIn(ctx: CatalogAuthContext, http: CatalogHttp, kind: typeof SLACK_CHANNEL | typeof SLACK_THREAD, { channel, ts }: { channel: string; ts: string }, oldest: string, news: (row: Row) => boolean, known: boolean): Promise<{ rows: Row[]; more: boolean } | undefined> {
  const thread = kind === SLACK_THREAD, rows: Row[] = [];
  for (let position = "", page = 0; page < PAGES_MOST; page += 1) {
    const url = `${API}${thread ? "conversations.replies" : "conversations.history"}?${new URLSearchParams({ channel, ...(thread ? { ts } : {}), oldest, limit: PAGE, ...(position ? { cursor: position } : {}) })}`;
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
  return { rows, more: false };
}

export const slackThings: CatalogThings = {
  messages: [{ kind: SLACK_CHANNEL, target: true }, { kind: SLACK_THREAD, target: true }, { kind: SLACK_MESSAGE, settings: { kind: SLACK_MESSAGE } }],
  async read(ctx, http, { cursor, since, settings, now }) {
    const before = readCursor(cursor), own = before?.own ?? await ownerOf(ctx, http), from = before?.ts ?? stampOf(Date.parse(since));
    // It stands elsewhere each time: who takes along is told what came between two places.
    if (settings.kind === SLACK_MESSAGE) return { items: await toThePerson(ctx, http, own, since), cursor: { own, ts: stampOf(now.getTime()) } satisfies Cursor };
    const kind = settings.kind === SLACK_THREAD ? SLACK_THREAD : SLACK_CHANNEL, name = String(settings.target ?? ""), place = placeOf(kind, name);
    // No such name leads anywhere: Slack is not asked.
    if (!place) throw new CatalogLiveError("configuration");
    // A thread comes with the message it began with, whenever that was.
    const isNews = (row: Row) => later(text(row.ts), from) && isSaid(row) && text(row.user) !== own && text(row.ts) !== place.ts;
    const said = await saidIn(ctx, http, kind, place, from, isNews, !!before);
    if (!said) return { items: [item({ externalId: `slack-${name}`, title: name, occurredAt: now.toISOString(), message: { kind, id: name, what: "gone", revision: "gone" } })], cursor: { own, ts: from } satisfies Cursor };
    const latest = said.rows.filter(isNews).map(row => text(row.ts)).sort((a, b) => Number(a) - Number(b)).at(-1);
    return { items: latest === undefined ? [] : [item({ externalId: `slack-${name}`, title: name, occurredAt: unixTime(latest, 1_000) ?? now.toISOString(), message: { kind, id: name, revision: latest } })],
      cursor: { own, ts: [from, ...said.rows.map(row => text(row.ts))].reduce((one, other) => later(other, one) ? other : one) } satisfies Cursor, more: said.more };
  },
};

/** Direct messages to the person, and messages that mention them, as Slack's search finds them: newest first, back to then. It may find one a little later than it was written. */
async function toThePerson(ctx: CatalogAuthContext, http: CatalogHttp, own: string, since: string): Promise<ReturnType<typeof item>[]> {
  const found = new Map<string, Row>(), back_to = Date.parse(since) / 1_000;
  for (const query of ["to:me", `<@${own}>`]) for (let page = 1; page <= PAGES_MOST; page += 1) {
    const { json } = await http.json(get(`${API}search.messages?${new URLSearchParams({ query, sort: "timestamp", sort_dir: "desc", count: PAGE, page: String(page) })}`, bearer(ctx)));
    const messages = asRecord(asRecord(json)?.messages), rows = asList(messages?.matches).filter(isRecord);
    for (const row of rows) { const channel = nestedText(asRecord(row.channel), ["id"]); if (channel && text(row.ts) && text(row.user) !== own) found.set(`${channel}/${text(row.ts)}`, row); }
    if (!rows.length || rows.some(row => Number(text(row.ts)) < back_to) || page >= Number(nestedText(messages, ["paging", "pages"]) || 1)) break;
  }
  return [...found].map(([id, row]) => item({ externalId: `slack-${id}`, title: id, url: text(row.permalink) || undefined, occurredAt: unixTime(row.ts, 1_000), message: { kind: SLACK_MESSAGE, id, revision: text(row.ts), what: "made", listed: true } }));
}
