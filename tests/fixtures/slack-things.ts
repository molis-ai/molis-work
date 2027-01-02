import type { OAuthNetworkAnswer } from "./oauth-network.js";

export interface FakeMessage { readonly channel: string; readonly ts: string; readonly user: string; readonly text: string; readonly subtype?: string; /** The message its thread began with. */ readonly thread_ts?: string }
/** One workspace as Slack answers for the account U9. */
export function slackThings() {
  const world = { messages: [] as FakeMessage[], /** Conversations the account is not in. */ shut: new Set<string>(), asked: [] as string[], /** Found by search only from then on. */ late: new Map<string, number>() };
  const NAMES: Readonly<Record<string, string>> = { U1: "王", U2: "李", U9: "林晚" }, ok = (value: object) => Response.json({ ok: true, ...value }), no = (error: string) => Response.json({ ok: false, error });
  const answer: OAuthNetworkAnswer = url => {
    const { pathname, searchParams } = new URL(url), method = pathname.slice("/api/".length), channel = searchParams.get("channel") ?? "", oldest = Number(searchParams.get("oldest") ?? 0), limit = Number(searchParams.get("limit") ?? 100), start = Number(searchParams.get("cursor") ?? 0);
    world.asked.push(method);
    if (method === "auth.test") return ok({ user: "linwan", user_id: "U9", team: "Corner", team_id: "T1" });
    if (method === "users.info") { const name = NAMES[searchParams.get("user")!]; return name ? ok({ user: { name, real_name: name } }) : no("user_not_found"); }
    if (method === "search.messages") {
      const mine = searchParams.get("query") === "to:me", found = world.messages.filter(one => (mine ? one.channel.startsWith("D") : one.text.includes(searchParams.get("query")!)) && (world.late.get(one.ts) ?? 0) <= world.asked.filter(name => name === "search.messages").length).sort((a, b) => Number(b.ts) - Number(a.ts));
      const page = Number(searchParams.get("page")), size = Number(searchParams.get("count"));
      return ok({ messages: { matches: found.slice((page - 1) * size, page * size).map(({ channel: id, ...one }) => ({ ...one, channel: { id }, permalink: `https://corner.slack.com/archives/${id}/p${one.ts}` })), paging: { pages: Math.ceil(found.length / size), total: found.length } } });
    }
    const here = world.messages.filter(one => one.channel === channel);
    if (!here.length) return no("channel_not_found");
    if (world.shut.has(channel)) return no("not_in_channel");
    if (method === "conversations.history") { const found = here.filter(one => (!one.thread_ts || one.thread_ts === one.ts) && Number(one.ts) > oldest).sort((a, b) => Number(b.ts) - Number(a.ts)); return ok({ messages: found.slice(0, limit), has_more: found.length > limit }); }
    const named = here.find(one => one.ts === searchParams.get("ts"));
    if (!named) return no("thread_not_found");
    const root = named.thread_ts ?? named.ts, found = here.filter(one => one.ts === root || one.thread_ts === root && Number(one.ts) > oldest).sort((a, b) => Number(a.ts) - Number(b.ts)), end = start + limit;
    return ok({ messages: found.slice(start, end), has_more: end < found.length, ...(end < found.length ? { response_metadata: { next_cursor: String(end) } } : {}) });
  };
  return { world, answer };
}
