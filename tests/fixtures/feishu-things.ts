import { completeApiOAuth, startApiOAuth } from "@molis-ai/molis-work-service-connectors";
import type { OAuthNetworkAnswer } from "./oauth-network.js";

export interface FakeChatMessage {
  readonly id: string; readonly chat: string; /** In milliseconds. */ readonly at: number; /** `ou_…`, or `cli_…` for an app. */ readonly from: string; readonly text?: string; readonly type?: string; readonly content?: object; readonly deleted?: true;
  readonly mentions?: readonly { readonly key: string; readonly id: string; readonly name: string }[];
}
const ORIGIN = "http://127.0.0.1:4179", ME = "ou_me", SCOPES = ["im:message:readonly", "im:message.group_msg:get_as_user", "im:message.p2p_msg:get_as_user", "search:message", "contact:contact.base:readonly"];

/** The person signs in to Feishu or Lark themself, and lets it read their messages. */
export async function signInAsPerson(home: string, serviceId: "feishu" | "lark"): Promise<string> {
  const sign = async (upgrade?: { connectionId: string; additionalScopes: string[] }) => {
    const start = await startApiOAuth(home, { serviceId, origin: ORIGIN, displayName: "林晚", ...(upgrade ? { ...upgrade, clientId: "" } : { clientId: "cli_fixture", clientSecret: "fixture-secret" }) }), params = new URL(start.authorization_url).searchParams;
    await completeApiOAuth(home, { origin: ORIGIN, state: params.get("state")!, code: "fixture-code" }, async (_url, init) => Response.json(init?.method === "POST" ? { code: 0, scope: params.get("scope"), access_token: "fixture-person", refresh_token: "fixture-refresh", expires_in: 7_200 } : { code: 0, data: { name: "林晚", open_id: ME } }));
    return start.connection_id;
  };
  return sign({ connectionId: await sign(), additionalScopes: SCOPES });
}

/** Feishu as it answers the person who signed in (林晚), or an app. Direct messages are in chats whose name begins with `p2p`. */
export function feishuThings() {
  const NAMES: Readonly<Record<string, string>> = { ou_wang: "王", ou_li: "李", [ME]: "林晚" };
  const world = { messages: [] as FakeChatMessage[], /** Conversations the account, or the app it was connected through, is not in. */ shut: new Set<string>(), /** In every group besides those who write. */ others: 0, /** The sign-in is over, which it says with this status. */ over: 0, asked: [] as string[], searched: [] as { filter: Record<string, unknown> }[], /** Found by search only from so many searches on. */ late: new Map<string, number>() };
  const ok = (data: object) => Response.json({ code: 0, msg: "success", data }), no = (code: number, status = 400) => Response.json({ code, msg: "refused" }, { status });
  const shown = ({ id, chat, at, from, text, type = "text", content = { text }, deleted, mentions = [] }: FakeChatMessage) => ({ message_id: id, chat_id: chat, create_time: String(at), msg_type: type, deleted: deleted ?? false, sender: { id: from, id_type: from.startsWith("cli_") ? "app_id" : "open_id", sender_type: from.startsWith("cli_") ? "app" : "user" }, mentions, body: { content: JSON.stringify(content) } });
  const answer: OAuthNetworkAnswer = (url, init) => {
    const { pathname, searchParams } = new URL(url), path = pathname.slice("/open-apis/".length), person = init.headers.authorization === "Bearer fixture-person" || init.headers.Authorization === "Bearer fixture-person";
    if (path === "auth/v3/tenant_access_token/internal") return Response.json({ code: 0, tenant_access_token: "fixture-app", expire: 7_200 });
    world.asked.push(path);
    if (world.over) return no(99_991_677, world.over);
    if (path === "authen/v1/user_info") return person ? ok({ name: "林晚", open_id: ME }) : no(20_005, 200);
    const group = /^im\/v1\/chats\/(\w+)\/members$/u.exec(path)?.[1];
    if (group) {
      if (world.shut.has(group)) return no(232_011);
      const members = [...Array.from({ length: world.others }, (_, n) => [`ou_other${n}`, `同事 ${n}`]), ...Object.entries(NAMES)], start = Number(searchParams.get("page_token") ?? 0), end = start + Number(searchParams.get("page_size"));
      return ok({ items: members.slice(start, end).map(([member_id, name]) => ({ member_id_type: "open_id", member_id, name })), has_more: end < members.length, ...(end < members.length ? { page_token: String(end) } : {}), member_total: members.length });
    }
    // An app is shown only whom it was let see.
    if (path.startsWith("contact/v3/users/")) { if (!person) return no(41_050); const name = NAMES[path.slice("contact/v3/users/".length)]; return name ? ok({ user: { name } }) : no(41_050); }
    if (path === "im/v1/messages/search") {
      const body = JSON.parse(init.body) as { filter: { chat_type?: string; is_at_me?: boolean; time_range: { start_time: string; end_time: string } } }, { chat_type, is_at_me, time_range } = body.filter;
      world.searched.push(body);
      if (!person || "query" in body) return no(230_001);
      const found = world.messages.filter(one => one.at >= Date.parse(time_range.start_time) && one.at < Date.parse(time_range.end_time) && (chat_type === "p2p" ? one.chat.startsWith("oc_p2p") : is_at_me && one.mentions?.some(({ id }) => id === ME)) && (world.late.get(one.id) ?? 0) <= world.searched.length), size = Number(searchParams.get("page_size") ?? 15);
      return ok({ items: found.slice(0, size).map(one => ({ id: one.id, meta_data: { message_id: one.id, type: one.type ?? "text", create_time: new Date(one.at).toISOString().replace("Z", "+00:00"), chat_id: one.chat, from_id: one.from, is_p2p_chat: one.chat.startsWith("oc_p2p") } })), has_more: found.length > size, total: found.length });
    }
    if (path.startsWith("im/v1/messages/")) { const one = world.messages.find(({ id }) => id === path.slice("im/v1/messages/".length)); return !one ? no(230_001) : world.shut.has(one.chat) ? no(230_002) : one.deleted ? no(230_110) : ok({ items: [shown(one)] }); }
    const chat = searchParams.get("container_id") ?? "", here = world.messages.filter(one => one.chat === chat);
    if (!here.length) return no(230_001);
    if (world.shut.has(chat)) return no(230_002);
    const from = Number(searchParams.get("start_time") ?? 0) * 1_000, until = Number(searchParams.get("end_time") ?? Infinity) * 1_000, found = here.filter(({ at }) => at >= from && at <= until).sort((a, b) => b.at - a.at), start = Number(searchParams.get("page_token") ?? 0), end = start + Number(searchParams.get("page_size"));
    return ok({ items: found.slice(start, end).map(shown), has_more: end < found.length, ...(end < found.length ? { page_token: String(end) } : {}) });
  };
  return { world, answer };
}
