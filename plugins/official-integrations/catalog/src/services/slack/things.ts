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
/** None there, or none that the account is shown: a bot has to be in the channel. */
const NOT_THERE = new Set(["channel_not_found", "thread_not_found", "not_in_channel"]);

/** Who the account is there: what it wrote is no news to it. */
const own = async (ctx: CatalogAuthContext, http: CatalogHttp): Promise<string> => text(asRecord((await http.json(get(`${API}auth.test`, bearer(ctx)))).json)?.user_id);
const later = (one: string, than: string): boolean => Number(one) > Number(than);
const stampOf = (iso: string): string => (Date.parse(iso) / 1_000).toFixed(6);

interface Cursor { /** The account there. */ readonly me: string; /** The latest it was told of. */ readonly ts: string }
const readCursor = (value: unknown): Cursor | undefined => isRecord(value) && typeof value.me === "string" && typeof value.ts === "string" ? value as unknown as Cursor : undefined;

/** What was said in that conversation or thread after then: of a thread the earliest of it first, page by page. Nothing where there is none, or the account is not shown it. */
async function saidIn(ctx: CatalogAuthContext, http: CatalogHttp, kind: typeof SLACK_CHANNEL | typeof SLACK_THREAD, { channel, ts }: { channel: string; ts: string }, oldest: string): Promise<{ rows: Row[]; more: boolean } | undefined> {
  const url = `${API}${kind === SLACK_THREAD ? "conversations.replies" : "conversations.history"}?${new URLSearchParams({ channel, ...(kind === SLACK_THREAD ? { ts } : {}), oldest, limit: PAGE })}`;
  try { const json = asRecord((await http.json(get(url, bearer(ctx)))).json); return { rows: asList(json?.messages).filter(isRecord), more: kind === SLACK_THREAD && json?.has_more === true }; }
  catch (error) { if (error instanceof CatalogLiveError && NOT_THERE.has(error.code ?? "")) return undefined; throw error; }
}

export const slackThings: CatalogThings = {
  messages: [{ kind: SLACK_CHANNEL, target: true }, { kind: SLACK_THREAD, target: true }, { kind: SLACK_MESSAGE, settings: { kind: SLACK_MESSAGE } }],
  async read(ctx, http, { cursor, since, settings, now }) {
    const before = readCursor(cursor), me = before?.me ?? await own(ctx, http), from = before?.ts ?? stampOf(since);
    if (settings.kind === SLACK_MESSAGE) return { items: await toThePerson(ctx, http, me, since), cursor: { me, ts: from } satisfies Cursor };
    const kind = settings.kind === SLACK_THREAD ? SLACK_THREAD : SLACK_CHANNEL, name = String(settings.target ?? ""), place = placeOf(kind, name);
    // No such name leads anywhere: Slack is not asked.
    if (!place) throw new CatalogLiveError("configuration");
    const said = await saidIn(ctx, http, kind, place, from);
    if (!said) return { items: [item({ externalId: `slack-${name}`, title: name, occurredAt: now.toISOString(), message: { kind, id: name, what: "gone", revision: "gone" } })], cursor: { me, ts: from } satisfies Cursor };
    // A thread comes with the message it began with, whenever that was.
    const { rows, more } = said, news = rows.filter(row => later(text(row.ts), from) && isSaid(row) && text(row.user) !== me && text(row.ts) !== place.ts).map(row => text(row.ts)), latest = news.sort((a, b) => Number(a) - Number(b)).at(-1);
    return { items: latest === undefined ? [] : [item({ externalId: `slack-${name}`, title: name, occurredAt: unixTime(latest, 1_000) ?? now.toISOString(), message: { kind, id: name, revision: latest } })],
      cursor: { me, ts: [from, ...rows.map(row => text(row.ts))].reduce((one, other) => later(other, one) ? other : one) } satisfies Cursor, more };
  },
};

/** Direct messages to the person, and messages that mention them, as Slack's search finds them: newest first, back to then. It may find one a little later than it was written. */
async function toThePerson(ctx: CatalogAuthContext, http: CatalogHttp, me: string, since: string): Promise<ReturnType<typeof item>[]> {
  const found = new Map<string, Row>(), back_to = Date.parse(since) / 1_000;
  for (const query of ["to:me", `<@${me}>`]) for (let page = 1; page <= PAGES_MOST; page += 1) {
    const { json } = await http.json(get(`${API}search.messages?${new URLSearchParams({ query, sort: "timestamp", sort_dir: "desc", count: PAGE, page: String(page) })}`, bearer(ctx)));
    const messages = asRecord(asRecord(json)?.messages), rows = asList(messages?.matches).filter(isRecord);
    for (const row of rows) { const channel = nestedText(asRecord(row.channel), ["id"]); if (channel && text(row.ts) && text(row.user) !== me) found.set(`${channel}/${text(row.ts)}`, row); }
    if (!rows.length || rows.some(row => Number(text(row.ts)) < back_to) || page >= Number(nestedText(messages, ["paging", "pages"]) || 1)) break;
  }
  return [...found].map(([id, row]) => item({ externalId: `slack-${id}`, title: id, url: text(row.permalink) || undefined, occurredAt: unixTime(row.ts, 1_000), message: { kind: SLACK_MESSAGE, id, revision: text(row.ts), what: "made", listed: true } }));
}
