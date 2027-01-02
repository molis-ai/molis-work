import type { OAuthNetworkAnswer } from "./oauth-network.js";

export interface FakeMessage {
  readonly channel: string; readonly ts: string; readonly user?: string; readonly text: string; readonly subtype?: string; /** The message its thread began with. */ readonly thread_ts?: string;
  readonly username?: string; readonly bot_id?: string; readonly files?: readonly object[]; readonly attachments?: readonly object[];
}
/** One workspace as Slack answers for U9 (林晚), or with a bot's token for the bot UB. */
export function slackThings() {
  const world = { messages: [] as FakeMessage[], /** Conversations the account is not in. */ shut: new Set<string>(), asked: [] as string[], /** Found by search only from then on. */ late: new Map<string, number>() };
  const NAMES: Readonly<Record<string, string>> = { U1: "王", U2: "李", U9: "林晚" }, ok = (value: object) => Response.json({ ok: true, ...value }), no = (error: string) => Response.json({ ok: false, error });
  const answer: OAuthNetworkAnswer = (url, init) => {
    const { pathname, searchParams } = new URL(url), method = pathname.slice("/api/".length), channel = searchParams.get("channel") ?? "", oldest = Number(searchParams.get("oldest") ?? 0), limit = Number(searchParams.get("limit") ?? 100), until = Number(searchParams.get("latest") ?? Infinity), within = (one: FakeMessage) => searchParams.get("inclusive") === "true" ? Number(one.ts) >= oldest && Number(one.ts) <= until : Number(one.ts) > oldest && Number(one.ts) < until, is_bot = /xoxb/u.test(JSON.stringify(init.headers)), start = Number(searchParams.get("cursor") ?? 0);
    world.asked.push(method);
    if (method === "auth.test") return ok(is_bot ? { user: "molis", user_id: "UB", bot_id: "B1", team: "Corner", team_id: "T1" } : { user: "linwan", user_id: "U9", team: "Corner", team_id: "T1" });
    if (method === "search.messages" && is_bot) return no("not_allowed_token_type");
    if (method === "users.info") { const name = NAMES[searchParams.get("user")!]; return name ? ok({ user: { name, real_name: name } }) : no("user_not_found"); }
    if (method === "search.messages") {
      const mine = searchParams.get("query") === "to:me", found = world.messages.filter(one => (mine ? one.channel.startsWith("D") : one.text.includes(searchParams.get("query")!)) && (world.late.get(one.ts) ?? 0) <= world.asked.filter(name => name === "search.messages").length).sort((a, b) => Number(b.ts) - Number(a.ts));
      const page = Number(searchParams.get("page")), size = Number(searchParams.get("count"));
      return ok({ messages: { matches: found.slice((page - 1) * size, page * size).map(({ channel: id, ...one }) => ({ ...one, channel: { id }, permalink: `https://corner.slack.com/archives/${id}/p${one.ts}` })), paging: { pages: Math.ceil(found.length / size), total: found.length } } });
    }
    const here = world.messages.filter(one => one.channel === channel);
    if (!here.length) return no("channel_not_found");
    if (world.shut.has(channel)) return no("not_in_channel");
    if (method === "conversations.history") { const found = here.filter(one => (!one.thread_ts || one.thread_ts === one.ts) && within(one)).sort((a, b) => Number(b.ts) - Number(a.ts)), end = start + limit;
      return ok({ messages: found.slice(start, end).map(one => { const reply_count = here.filter(other => other.thread_ts === one.ts && other.ts !== one.ts).length; return { ...one, ...(reply_count ? { reply_count } : {}) }; }), has_more: end < found.length, ...(end < found.length ? { response_metadata: { next_cursor: String(end) } } : {}) });
    }
    const named = here.find(one => one.ts === searchParams.get("ts"));
    if (!named) return no("thread_not_found");
    const root = named.thread_ts ?? named.ts, found = here.filter(one => one.ts === root || one.thread_ts === root && within(one)).sort((a, b) => Number(a.ts) - Number(b.ts)), end = start + limit;
    return ok({ messages: found.slice(start, end), has_more: end < found.length, ...(end < found.length ? { response_metadata: { next_cursor: String(end) } } : {}) });
  };
  return { world, answer };
}
