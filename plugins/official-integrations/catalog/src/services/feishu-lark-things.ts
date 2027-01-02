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
/** One message as its words: what is not text is named by what it is. */
export function wordsOf(row: unknown): string {
  const of = asRecord(row), type = text(of?.msg_type), names = named(of?.mentions), raw = nestedText(of, ["body", "content"]);
  let content: unknown;
  try { content = JSON.parse(raw); } catch { return raw; }
  const put = (words: string) => words.replace(/@_user_\d+/gu, key => names.get(key) ?? key);
  if (type === "text") return put(text(asRecord(content)?.text));
  if (type === "post") {
    const rows = asList(asRecord(content)?.content).map(line => asList(line).filter(isRecord).map(part => part.tag === "at" ? names.get(text(part.user_id)) ?? `@${text(part.user_name) || "somebody"}` : part.tag === "img" ? "[image]" : text(part.text)).join(""));
    return put([text(asRecord(content)?.title), ...rows].filter(Boolean).join("\n"));
  }
  const name = inLine(text(asRecord(content)?.file_name));
  return `[${inLine(type) || "message"}${name ? `: ${name}` : ""}]`;
}

const LATE_MS = 60 * 60_000, PAGE = 30, DEEPEST = 6;
const SEARCH = (service: Service) => `${originOf(service)}/open-apis/im/v1/messages/search?page_size=${PAGE}&user_id_type=open_id`;
const time_range = closed({ start_time: { type: "string" }, end_time: { type: "string" } });
/** None there, or none that the account is shown: an app has to be in the group. */
const NOT_THERE = new Set(["230001", "230002", "230073", "231203"]), NOT_LET = new Set(["230027", "99991672", "99991679"]);

interface Cursor { /** Who signed in; empty for an app. */ readonly me: string; /** The latest it was told of, or when it was last asked. */ readonly at: number }
const readCursor = (value: unknown): Cursor | undefined => isRecord(value) && typeof value.me === "string" && typeof value.at === "number" ? value as unknown as Cursor : undefined;
const madeAt = (row: Row): number => Number(text(row.create_time)) || 0;

/** Direct messages to the person and messages that mention them or everybody, between two moments. The search says neither in which order it answers nor may a page be named, so a time with too many is asked for in halves. */
async function toThePerson(ctx: CatalogAuthContext, http: CatalogHttp, service: Service, from: number, until: number, whose: { readonly chat_type: "p2p" } | { readonly is_at_me: true }, depth = 0): Promise<Row[]> {
  const iso = (at: number) => new Date(at).toISOString().replace(/\.\d+Z$/u, "Z"), data = asRecord(asRecord((await http.json(post(SEARCH(service), bearer(ctx), { filter: { ...whose, time_range: { start_time: iso(from), end_time: iso(until) } } }))).json)?.data);
  if (data?.has_more !== true || depth === DEEPEST || until - from < 4_000) return asList(data?.items).filter(isRecord);
  const middle = Math.round((from + until) / 2_000) * 1_000;
  return [...await toThePerson(ctx, http, service, from, middle, whose, depth + 1), ...await toThePerson(ctx, http, service, middle, until, whose, depth + 1)];
}

export function chatThings(service: Service): CatalogThings {
  const { chat, message } = kindsOf(service), api = `${originOf(service)}/open-apis/`;
  const own = async (ctx: CatalogAuthContext, http: CatalogHttp) => ctx.extra.auth_method === "oauth" ? nestedText(asRecord((await http.json(get(`${api}authen/v1/user_info`, bearer(ctx)))).json), ["data", "open_id"]) : "";
  return {
    messages: [{ kind: chat, target: true }, { kind: message, settings: { kind: message } }],
    read_posts: [readPost(SEARCH(service), {}, { filter: { anyOf: [closed({ chat_type: { type: "string", const: "p2p" }, time_range }), closed({ is_at_me: { type: "boolean", const: true }, time_range })] } })],
    async read(ctx, http, { cursor, since, settings, now }) {
      const before = readCursor(cursor), me = before?.me ?? await own(ctx, http);
      if (settings.kind === message) {
        const from = Date.parse(since) - LATE_MS, until = now.getTime() + 60_000, found = new Map<string, Row>();
        for (const whose of [{ chat_type: "p2p" }, { is_at_me: true }] as const) for (const row of await toThePerson(ctx, http, service, from, until, whose)) {
          const about = asRecord(row.meta_data), id = text(about?.message_id, row.id);
          if (about && id && text(about.from_id) !== me) found.set(id, about);
        }
        return { cursor: { me, at: now.getTime() } satisfies Cursor, items: [...found].map(([id, about]) => item({ externalId: `${service}-${id}`, title: id, occurredAt: new Date(Date.parse(text(about.create_time)) || now.getTime()).toISOString(), message: { kind: message, id, revision: id, what: "made", listed: true } })) };
      }
      const name = String(settings.target ?? ""), from = before?.at ?? Date.parse(since);
      // No such name leads anywhere: nobody is asked.
      if (!isChatId(name)) throw new CatalogLiveError("configuration");
      const told = (at: number, message: object) => item({ externalId: `${service}-${name}`, title: name, occurredAt: new Date(at).toISOString(), message: { kind: chat, id: name, ...message } });
      let rows: Row[];
      try { rows = asList(asRecord(asRecord((await http.json(get(`${api}im/v1/messages?${new URLSearchParams({ container_id_type: "chat", container_id: name, start_time: String(Math.floor(from / 1_000)), sort_type: "ByCreateTimeDesc", page_size: "50" })}`, bearer(ctx)))).json)?.data)?.items).filter(isRecord); }
      catch (error) {
        if (error instanceof CatalogLiveError && NOT_LET.has(error.code ?? "")) throw new CatalogLiveError("needs_auth", error.status, "The account lacks a permission", undefined, undefined, error.code);
        if (!(error instanceof CatalogLiveError) || !NOT_THERE.has(error.code ?? "")) throw error;
        return { cursor: { me, at: from } satisfies Cursor, items: [told(now.getTime(), { what: "gone", revision: "gone" })] };
      }
      const news = rows.filter(row => madeAt(row) > from && isFromOthers(row, me)).sort((a, b) => madeAt(b) - madeAt(a))[0];
      return { cursor: { me, at: Math.max(from, ...rows.map(madeAt)) } satisfies Cursor, items: news ? [told(madeAt(news), { revision: text(news.message_id) })] : [] };
    },
  };
}
