import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { asList, asRecord, bearer, CatalogLiveError, nestedText, text, type CatalogAuthContext, type CatalogHttp, type CatalogThings } from "../http.js";
import { closed, get, item, post, readPost } from "../catalog-entry.js";
import { inLine } from "./thing-text.js";

/**
 * What of Feishu and Lark can be waited for (S-97): new messages in one group, and what is written to the person, which is a direct message or one that mentions them. What the
 * account wrote itself is none of it. An app is told of messages by the name of the app that sent each, and not what its own name is: with the sign-in of an app, no app's messages count.
 */
type Service = "feishu" | "lark";
export const kindsOf = (service: Service) => ({ chat: `${service}_chat`, message: `${service}_message` });
export const originOf = (service: Service): string => service === "feishu" ? "https://open.feishu.cn" : "https://open.larksuite.com";
export const isChatId = (name: string): boolean => /^oc_[a-zA-Z0-9]{8,64}$/u.test(name);
export const isMessageId = (name: string): boolean => /^om_[a-zA-Z0-9_-]{8,128}$/u.test(name);
type Row = Record<string, unknown>;

/** Who wrote it: a person by their id, an app by its own. */
const senderOf = (row: unknown) => asRecord(asRecord(row)?.sender);
/** Somebody else said it. `me`: the person who signed in; empty for an app. */
export const isFromOthers = (row: unknown, me: string): boolean => { const sender = senderOf(row), type = text(sender?.sender_type); return asRecord(row)?.deleted !== true && text(asRecord(row)?.msg_type) !== "system" && (me ? text(sender?.id) !== me : type !== "app"); };

const named = (mentions: unknown): ReadonlyMap<string, string> => new Map(asList(mentions).filter(isRecord).map(one => [text(one.key), `@${inLine(text(one.name)) || "somebody"}`]));
/** One message as its words; what is not text is named by what it is, and by its title where it has one (`no_words`), which nobody wrote. */
export function saidIn(row: unknown): { readonly words: string; readonly no_words?: true } {
  const of = asRecord(row), type = text(of?.msg_type), names = named(of?.mentions), raw = nestedText(of, ["body", "content"]);
  let content: Row | null;
  try { content = asRecord(JSON.parse(raw)); } catch { return { words: raw }; }
  const put = (words: unknown) => typeof words === "string" ? words.replace(/@_user_\d+/gu, key => names.get(key) ?? key) : "";
  const part = (one: Row): string => one.tag === "at" ? names.get(text(one.user_id)) ?? `@${text(one.user_name) || "somebody"}` : one.tag === "img" ? "[image]"
    : one.tag === "a" && text(one.href) && text(one.href) !== text(one.text) ? `${put(one.text)} (${text(one.href)})` : put(one.text);
  const rich = (title: unknown, body: unknown): string => [put(title), ...(Array.isArray(body) ? body.map(line => asList(line).filter(isRecord).map(part).join("")) : [])].filter(Boolean).join("\n");
  if (type === "text") return { words: put(content?.text) };
  // A card is listed the way a rich text is.
  const words = rich(content?.title, content?.content ?? content?.elements);
  if (words) return { words };
  // A file, a place, a vote, an event, and a task, whose title is a rich text.
  const task = asRecord(content?.summary), name = inLine(text(content?.file_name, content?.name, content?.topic, content?.summary) || rich(task?.title, task?.content));
  return { words: `[${inLine(type) || "message"}${name ? `: ${name}` : ""}]`, no_words: true };
}

/** A message may be found by search only a while after it was written. */
const LATE_MS = 60 * 60_000, PAGES_MOST = 5;
/** So many searches at a time: with the twenty times somebody who waits goes on at once, they stay below the hundred a minute that the service allows. */
const SEARCHES_MOST = 4;
const SEARCH = (service: Service) => `${originOf(service)}/open-apis/im/v1/messages/search`;
const time_range = closed({ start_time: { type: "string" }, end_time: { type: "string" } });
/** There is such a group and the account is not shown it, such as an app that is not in it; or the account was not let read messages. */
const NOT_SHOWN = new Set(["230002", "230006", "230013", "230027", "230050", "230073", "231203", "231204", "99991672", "99991679"]), NO_SUCH = "230001";

/** What is searched for: direct messages to the person, or messages that mention them or everybody; from when until when, in seconds. */
type Search = readonly [whose: "direct" | "mentions", from: number, until: number];
interface Cursor {
  /** Who signed in; empty for an app. */
  readonly me: string;
  /** The latest it was told of, or when it was last asked. */
  readonly at: number;
  /** What was not read yet of what came after that: until when of a group's messages it goes on, and when the latest of them all was written; or what is still to be searched, and when that began. */
  readonly left?: { readonly until: number; readonly latest: number } | { readonly searches: readonly Search[]; readonly asked: number };
}
const readCursor = (value: unknown): Cursor | undefined => isRecord(value) && typeof value.me === "string" && typeof value.at === "number" ? value as unknown as Cursor : undefined;
const madeAt = (row: Row): number => Number(text(row.create_time)) || 0;

/**
 * What is written to the person. The one address a reading POST has names no page, so a time that holds more than one answer brings is asked for in halves, until nothing of it is left: what there
 * was no time for is in the cursor, and comes first the next time.
 */
async function toThePerson(ctx: CatalogAuthContext, http: CatalogHttp, service: Service, { me, at, left }: Cursor, now: number): ReturnType<CatalogThings["read"]> {
  const from = Math.floor((at - LATE_MS) / 1_000), until = Math.ceil(now / 1_000) + 60, found = new Map<string, Row>(), iso = (seconds: number) => new Date(seconds * 1_000).toISOString().replace(".000Z", "Z");
  // Begun too long ago, what came since would be heard of only after all of it, and too late to count: it begins anew.
  const { searches, asked } = left && "searches" in left && now - left.asked < LATE_MS ? left : { searches: [["direct", from, until], ["mentions", from, until]] as const, asked: now }, rest: Search[] = [...searches];
  for (let times = 0; times < SEARCHES_MOST && rest.length; times += 1) {
    const [whose, start, end] = rest.shift()!, filter = { ...(whose === "direct" ? { chat_type: "p2p" } : { is_at_me: true }), time_range: { start_time: iso(start), end_time: iso(end) } };
    const data = asRecord(asRecord((await http.json(post(SEARCH(service), bearer(ctx), { filter }))).json)?.data), rows = asList(data?.items).filter(isRecord), middle = Math.floor((start + end) / 2);
    // Within one second there is nothing to halve.
    if (data?.has_more === true && rows.length && middle > start) { rest.unshift([whose, start, middle], [whose, middle, end]); continue; }
    for (const row of rows) {
      const about = asRecord(row.meta_data), id = text(about?.message_id, row.id);
      if (about && id && text(about.from_id) !== me) found.set(id, about);
    }
  }
  const kind = kindsOf(service).message, more = rest.length > 0;
  return { items: [...found].map(([id, about]) => item({ externalId: `${service}-${id}`, title: id, occurredAt: new Date(Date.parse(text(about.create_time)) || now).toISOString(), message: { kind, id, revision: id, what: "made", listed: true } })),
    cursor: (more ? { me, at, left: { searches: rest, asked } } : { me, at: asked }) satisfies Cursor, more };
}

export function chatThings(service: Service): CatalogThings {
  const { chat, message } = kindsOf(service), api = `${originOf(service)}/open-apis/`;
  const own = async (ctx: CatalogAuthContext, http: CatalogHttp) => ctx.extra.auth_method === "oauth" ? nestedText(asRecord((await http.json(get(`${api}authen/v1/user_info`, bearer(ctx)))).json), ["data", "open_id"]) : "";
  return {
    messages: [{ kind: chat, icon: "message", target: true }, { kind: message, icon: "message", settings: { kind: message } }],
    read_posts: [readPost(SEARCH(service), {}, { filter: { anyOf: [closed({ chat_type: { type: "string", const: "p2p" }, time_range }), closed({ is_at_me: { type: "boolean", const: true }, time_range })] } })],
    async read(ctx, http, { cursor, since, settings, now }) {
      const before = readCursor(cursor), me = before?.me ?? await own(ctx, http), from = before?.at ?? Date.parse(since);
      if (settings.kind === message) return toThePerson(ctx, http, service, { me, at: from, ...(before?.left ? { left: before.left } : {}) }, now.getTime());
      const name = String(settings.target ?? ""), left = before?.left && "until" in before.left ? before.left : undefined;
      // No such name leads anywhere: nobody is asked.
      if (!isChatId(name)) throw new CatalogLiveError("configuration");
      const told = (at: number, message: object) => item({ externalId: `${service}-${name}`, title: name, occurredAt: new Date(at).toISOString(), message: { kind: chat, id: name, ...message } });
      const isNews = (row: Row) => madeAt(row) > from && isFromOthers(row, me), rows: Row[] = [];
      let position = "";
      // The latest comes first: read on until somebody else is found to have said something.
      for (let page = 0; page < PAGES_MOST && !rows.some(isNews); page += 1) {
        const query = new URLSearchParams({ container_id_type: "chat", container_id: name, start_time: String(Math.floor(from / 1_000)), ...(left ? { end_time: String(Math.ceil(left.until / 1_000)) } : {}), sort_type: "ByCreateTimeDesc", page_size: "50", ...(position ? { page_token: position } : {}) });
        try {
          const data = asRecord(asRecord((await http.json(get(`${api}im/v1/messages?${query}`, bearer(ctx)))).json)?.data);
          rows.push(...asList(data?.items).filter(isRecord));
          position = data?.has_more === true ? text(data.page_token) : "";
        } catch (error) {
          const code = error instanceof CatalogLiveError ? error.code ?? "" : "";
          if (code === NO_SUCH && !before) return { cursor: { me, at: from } satisfies Cursor, items: [told(now.getTime(), { what: "gone", revision: "gone" })] };
          if (code === NO_SUCH || NOT_SHOWN.has(code)) throw new CatalogLiveError("needs_auth", undefined, "The account is not shown this group", undefined, undefined, code);
          throw error;
        }
        if (!position) break;
      }
      const news = rows.filter(isNews).sort((a, b) => madeAt(b) - madeAt(a))[0], latest = Math.max(left?.latest ?? from, ...rows.map(madeAt)), more = !news && position !== "" && rows.length > 0;
      return { items: news ? [told(madeAt(news), { revision: text(news.message_id) })] : [], more,
        // So much came in that nobody else said that what somebody did say is further back: it is looked for from there, and what was read by then is not read again.
        cursor: (more ? { me, at: from, left: { until: Math.min(...rows.map(madeAt)), latest } } : { me, at: latest }) satisfies Cursor };
    },
  };
}
