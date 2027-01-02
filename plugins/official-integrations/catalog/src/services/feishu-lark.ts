import type { ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionError, actionErrorKind, arraySchema, errorCode, type InferActionInput, objectSchema, serviceAction, type ServiceCall, serviceSubject } from "@molis-ai/molis-work-plugin-sdk";
import { externalDocumentErrors, isHost, record, string, type DocumentLocation, type DocumentRequests, type DocumentSourceReading } from "../document-import.js";
import { catalogFallback } from "../fallback-text.js";
import type { ServiceActions } from "../service-actions.js";
import { accessFailures, cursor, jsonContentTypeHeader as headers, segment, str, stringSchema as text } from "./action-helpers.js";
import { isChatId, isFromOthers, isMessageId, kindsOf, saidIn } from "./feishu-lark-things.js";
import { BEFORE_THESE, called, inLine, latestThatFit, parts, quoted } from "./thing-text.js";

const code = { type: "integer" } as const;
const chat = objectSchema({ chat_id: str, name: text });
const message = objectSchema({ message_id: str, msg_type: str, body: objectSchema({ content: text }), create_time: str });
const content = objectSchema({ content: text });
const receipt = objectSchema({ message_id: str });
const document = objectSchema({ document_id: str });
const fields = { msg_type: { type: "string", const: "text" }, content: str } as const;
const definite_failures = { ...accessFailures, 99991661: "reauth_required", 99991663: "reauth_required", 99991672: "scope_required", 99991679: "forbidden" } as const;
const send = { method: "POST", path: "/open-apis/im/v1/messages?receive_id_type=chat_id", definite_failures } as const;
const reply = { method: "POST", path: "/open-apis/im/v1/messages/{message_id}/reply", definite_failures } as const;
const create = { method: "POST", path: "/open-apis/docx/v1/documents", definite_failures } as const;
const scopes = ["im:message:send_as_bot"];

/** What the service's own numbers mean, as its documentation has them. Of one thing it says with 230001 or 230110 that there is none. */
const refusals: Readonly<Record<number, string>> = {
  99991661: "reauth_required", 99991663: "reauth_required", 99991668: "reauth_required", 99991677: "reauth_required", 99991672: "scope_required", 99991679: "scope_required", 230027: "scope_required", 99991400: "rate_limited",
};
const readFailure = (number: number): string => refusals[number] ?? "upstream", NOT_THERE: readonly unknown[] = ["230001", "230110"];

async function list<S extends typeof chat | typeof message>(path: string, params: URLSearchParams, item: S, { request, cursor, refuse }: ServiceCall) {
  const position = cursor.read();
  if (position) params.set("page_token", position);
  const page = objectSchema({ items: arraySchema(item), has_more: { type: "boolean" }, page_token: text }, ["items", "has_more"]);
  const { data } = await request(params.size ? path + "?" + params : path, { response: objectSchema({ code, data: page }, ["code"]) });
  if (data.code !== 0 || !data.data) return refuse(readFailure(data.code));
  const { items, page_token, has_more } = data.data;
  if (has_more && !page_token) return refuse("upstream");
  return { items, next_cursor: has_more && page_token ? cursor.next(page_token) : null };
}

async function deliver(path: string, input: unknown, { request, refuse }: ServiceCall) {
  const { data } = await request(path, { method: "POST", headers, body: JSON.stringify(input),
    response: objectSchema({ code, data: receipt }, ["code"]) });
  if (data.code !== 0 || !data.data) return refuse(String(data.code));
  return { message_id: data.data.message_id };
}

/** What a person lets an app read for them: groups, direct messages, and the search for either. */
const groupScopes = ["im:message:readonly", "im:message.group_msg:get_as_user"], personScopes = ["im:message.p2p_msg:get_as_user", "search:message", "contact:contact.base:readonly"];
/** So many pages are read in any case; more only until one is found that somebody else wrote. */
const PAGES = 4, PAGES_MOST = 20, MEMBER_PAGES = 10, PEOPLE = 30;
const line = objectSchema({ message_id: str, create_time: str, msg_type: str, deleted: { type: "boolean" }, chat_id: text, sender: objectSchema({ id: text, sender_type: text }, []), mentions: arraySchema(objectSchema({ key: text, name: text }, [])), body: objectSchema({ content: text }, []) }, ["message_id", "create_time", "msg_type"]);
type Line = { message_id: string; create_time: string; msg_type: string; deleted?: boolean; chat_id?: string; sender?: { id?: string; sender_type?: string }; mentions?: { key?: string; name?: string }[]; body?: { content?: string } };
/** One answer of the service. Whatever it refuses for, the message may be there and only not shown to this account, such as in a group that the app is not in: only what it says is not there is not there. */
async function asked(path: string, { request, refuse }: Pick<ServiceCall, "request" | "refuse">): Promise<{ rows: Line[]; next: string }> {
  const { data } = await request(path, { response: objectSchema({ code, data: objectSchema({ items: arraySchema(line), has_more: { type: "boolean" }, page_token: text }, []) }, ["code"]) }).catch((error: unknown) => {
    if (!refusedHere(error) || errorCode(error) === "service.reauth_required") throw error;
    const number = error instanceof ActionError ? error.details?.provider_code : undefined;
    return refuse(NOT_THERE.includes(number) ? "not_found" : refusals[Number(number)] ?? "forbidden");
  });
  return data.code === 0 ? { rows: data.data?.items ?? [], next: data.data?.has_more ? data.data.page_token ?? "" : "" } : refuse(readFailure(data.code));
}
/** The service refused this very request: not that it is down, or that it was asked too often. */
const refusedHere = (error: unknown): boolean => ["invalid", "forbidden", "not_found"].includes(actionErrorKind(error));
/** What only makes the rest easier to read, such as a name: nothing where the account may not read it. */
async function known<S extends ActionSchema>(path: string, data: S, { request }: Pick<ServiceCall, "request">): Promise<InferActionInput<S> | undefined> {
  try { const { data: answer } = await request(path, { response: objectSchema({ code, data }, ["code"]) }); return answer.code === 0 ? answer.data as InferActionInput<S> : undefined; }
  catch (error) { if (refusedHere(error)) return undefined; throw error; }
}
/** What those are called who wrote in a group, the latest first: its members say so to whoever is in it; of who is not among so many of them, or left, the directory may. */
async function namesIn(chat: string, writers: readonly string[], call: Pick<ServiceCall, "request">): Promise<ReadonlyMap<string, string>> {
  const names = new Map<string, string>();
  let position = "";
  for (let page = 0; page < MEMBER_PAGES && writers.some(id => !names.has(id)); page += 1) {
    const data = await known(`/open-apis/im/v1/chats/${chat}/members?${new URLSearchParams({ member_id_type: "open_id", page_size: "100", ...(position ? { page_token: position } : {}) })}`,
      objectSchema({ items: arraySchema(objectSchema({ member_id: text, name: text }, [])), has_more: { type: "boolean" }, page_token: text }, []), call);
    for (const { member_id, name } of data?.items ?? []) if (member_id && name) names.set(member_id, name);
    if (!(position = data?.has_more ? data.page_token ?? "" : "")) break;
  }
  for (const id of writers.filter(one => !names.has(one)).slice(0, PEOPLE)) names.set(id, await nameOf(id, call));
  return names;
}
/** What somebody is called, as far as the account may see them in the directory. */
const nameOf = async (id: string, call: Pick<ServiceCall, "request">): Promise<string> => (await known(`/open-apis/contact/v3/users/${encodeURIComponent(id)}?user_id_type=open_id`, objectSchema({ user: objectSchema({ name: text }, []) }, []), call))?.user?.name ?? "";
/** Who signed in; nobody, where that is an app. */
const ownId = async (call: Pick<ServiceCall, "request">): Promise<string> => (await known("/open-apis/authen/v1/user_info", objectSchema({ open_id: text }, []), call))?.open_id ?? "";
/** The messages as a model reads them, oldest first, as many of the latest as fit, and the latest of all that somebody else wrote. */
async function told(all: readonly Line[], me: string, namesOf: (writers: readonly string[]) => Promise<ReadonlyMap<string, string>>) {
  const names = await namesOf([...new Set([...all].reverse().flatMap(({ sender }) => sender?.sender_type === "user" && sender.id ? [sender.id] : []))]);
  const who = ({ sender }: Line) => sender?.sender_type === "user" ? `${called(names.get(sender.id ?? ""))} (${sender.id}${me && sender.id === me ? ", the person" : ""})` : `an app (${sender?.id ?? "unknown"})`;
  const lines = all.map(one => { const { words, no_words } = saidIn(one); return `- ${new Date(Number(one.create_time)).toISOString()} ${who(one)}: ${no_words ? `\n  ${words}` : words.trim() ? `\n${quoted(words.trim())}` : "(no words)"}`; });
  const { shown, earlier } = latestThatFit(lines), somebody = all.filter(one => isFromOthers(one, me)).at(-1), at = somebody ? all.indexOf(somebody) : earlier;
  return { shown, earlier, latest: somebody?.message_id ?? "none", before: at < earlier ? `${BEFORE_THESE}\n${lines[at]!}` : null };
}

type Words = Pick<Parameters<typeof serviceAction>[1], "title" | "description" | "title_text" | "description_text">;

export function chatAndDocs(service_id: "feishu" | "lark", createScope: string,
  words: Record<"chats" | "history" | "inChat" | "toThePerson" | "read" | "send" | "reply" | "create", Words>): ServiceActions {
  // The tenant token reports no grants. The provider checks the app's chat, message history and document permissions.
  const account = { service_id, methods: ["token"] } as const;
  const chats = serviceAction(service_id + ".chat.list", {
    ...words.chats, account, effect: "read", result_items: { list: "items", id: "chat_id", title: "name" },
    input: objectSchema({ cursor }, []), output: objectSchema({ items: arraySchema(chat), next_cursor: cursor }),
  }, (_, call) => list("/open-apis/im/v1/chats", new URLSearchParams(), chat, call));

  const history = serviceAction(service_id + ".chat.messages", {
    ...words.history, account, effect: "read", result_items: { list: "items", id: "message_id" },
    input: objectSchema({ chat_id: str, cursor }, ["chat_id"]), output: objectSchema({ items: arraySchema(message), next_cursor: cursor }),
  }, ({ chat_id }, call) => list("/open-apis/im/v1/messages",
    // Newest first, as every chat here is read. The service answers oldest first unless asked.
    new URLSearchParams({ container_id_type: "chat", container_id: chat_id, sort_type: "ByCreateTimeDesc", page_size: "50" }), message, call));

  const kinds = kindsOf(service_id);
  const inChat = serviceSubject(service_id + ".chat.context", kinds.chat, { ...words.inChat, account: { service_id, methods: ["token", "oauth"], scopes: groupScopes } }, async (name, call) => {
    if (!isChatId(name)) return call.refuse("not_found");
    const me = await ownId(call), rows: Line[] = [];
    let position = "";
    // What somebody else said last may be behind a lot that apps posted, or that the person wrote.
    for (let page = 0; page < PAGES || page < PAGES_MOST && !rows.some(one => isFromOthers(one, me)); page += 1) {
      const one = await asked(`/open-apis/im/v1/messages?${new URLSearchParams({ container_id_type: "chat", container_id: name, sort_type: "ByCreateTimeDesc", page_size: "50", ...(position ? { page_token: position } : {}) })}`, call);
      rows.push(...one.rows);
      if (!(position = one.next)) break;
    }
    const { shown, earlier, latest, before } = await told(rows.filter(({ deleted, msg_type }) => !deleted && msg_type !== "system").reverse(), me, writers => namesIn(name, writers, call));
    return { title: name, revision: latest, content: parts(`The latest messages in the group ${name}:`, position || earlier ? "Earlier ones are not here." : null, before, shown || "Nobody has written anything yet.") };
  });
  const toThePerson = serviceSubject(service_id + ".message.context", kinds.message, { ...words.toThePerson, account: { service_id, methods: ["oauth"], scopes: [...groupScopes, ...personScopes] } }, async (name, call) => {
    if (!isMessageId(name)) return call.refuse("not_found");
    const { rows: [one] } = await asked(`/open-apis/im/v1/messages/${name}?user_id_type=open_id`, call);
    if (!one || one.deleted) return call.refuse("not_found");
    return { title: inLine(saidIn(one).words).slice(0, 80) || name, revision: name, content: parts(`A message that was written to the person, directly or by mentioning them or everybody, in the conversation ${one.chat_id ?? "?"}:`, (await told([one], await ownId(call), async writers => new Map(await Promise.all(writers.map(async id => [id, await nameOf(id, call)] as const))))).shown) };
  });

  const read = serviceAction(service_id + ".document.read", {
    ...words.read, account, effect: "read",
    input: objectSchema({ document_id: segment }), output: content,
  }, async ({ document_id }, { request, refuse }) => {
    const { data } = await request(`/open-apis/docx/v1/documents/${encodeURIComponent(document_id)}/raw_content`,
      { response: objectSchema({ code, data: content }, ["code"]) });
    if (data.code !== 0 || !data.data) return refuse(readFailure(data.code));
    return { content: data.data.content };
  });

  const post = serviceAction(service_id + ".message.send", {
    ...words.send, account: { ...account, scopes, send }, effect: "external_send",
    input: objectSchema({ receive_id: str, ...fields }), output: receipt,
  }, (input, call) => deliver(send.path, input, call));

  const respond = serviceAction(service_id + ".message.reply", {
    ...words.reply, account: { ...account, scopes, send: reply }, effect: "external_send",
    input: objectSchema({ message_id: segment, ...fields }), output: receipt,
  }, ({ message_id, ...input }, call) => deliver(reply.path, input, call));

  const add = serviceAction(service_id + ".document.create", {
    ...words.create, account: { ...account, scopes: [createScope], send: create }, effect: "external_send",
    input: objectSchema({ title: str, folder_token: str }, ["title"]), output: document,
  }, async (input, { request, refuse }) => {
    const { data } = await request(create.path, { method: create.method, headers, body: JSON.stringify(input),
      response: objectSchema({ code, data: objectSchema({ document }) }, ["code"]) });
    if (data.code !== 0 || !data.data) return refuse(String(data.code));
    return { document_id: data.data.document.document_id };
  });

  return { actions: [chats, history, inChat, toThePerson, read, post, respond, add], additional_scopes: [...scopes, createScope, ...groupScopes, ...personScopes], scope_upgrade: "reconnect" };
}

const RESOURCE_ID = /^[A-Za-z0-9_-]{10,128}$/u;

async function feishuDocument(source: "feishu" | "lark", reference: DocumentLocation, reader: DocumentRequests) {
  const origin = source === "feishu" ? "https://open.feishu.cn" : "https://open.larksuite.com";
  let id = reference.id;
  if (reference.wiki) {
    const result = await reader.json(`${origin}/open-apis/wiki/v2/spaces/get_node?token=${encodeURIComponent(id)}`);
    const node = record(record(result.data).node);
    if (node.obj_type !== "docx") throw externalDocumentErrors.unsupported_document("Wiki node is not a docx document", { key: source === "feishu" ? "feishu.import.error.unsupported" : "lark.import.error.unsupported" });
    id = string(node.obj_token);
    if (!RESOURCE_ID.test(id)) throw externalDocumentErrors.provider("Invalid wiki document token", { key: "common.error.upstream" });
  }
  const page = await reader.json(`${origin}/open-apis/docx/v1/documents/${id}`);
  const document = record(record(page.data).document);
  if (string(document.document_id) !== id) throw externalDocumentErrors.provider("Document ID does not match the requested document", { key: "common.error.upstream" });
  const body = await reader.json(`${origin}/open-apis/docx/v1/documents/${id}/raw_content`);
  if (typeof record(body.data).content !== "string") throw externalDocumentErrors.provider("Document response has no body text", { key: "common.error.upstream" });
  return {
    source_id: id,
    title: string(document.title).trim() || catalogFallback(source === "feishu" ? "catalog.fallback.feishu-document" : "catalog.fallback.lark-document"),
    content: string(record(body.data).content),
    format: "text" as const,
    warnings: [{ key: "common.import.warning-lark-snapshot" }],
  };
}

/** A Feishu or Lark document: a docx link, or a wiki link whose node holds one, read as its raw text. */
export function larkDocuments(source: "feishu" | "lark"): DocumentSourceReading {
  return {
    locate(host, path) {
      const validHost = source === "feishu"
        ? isHost(host, "feishu.cn") : isHost(host, "larksuite.com") || isHost(host, "larkoffice.com");
      const matched = /^\/(docx|wiki)\/([A-Za-z0-9_-]{10,128})$/u.exec(path);
      return validHost && matched ? { id: matched[2]!, wiki: matched[1] === "wiki" } : null;
    },
    read: (location, reader) => feishuDocument(source, location, reader),
  };
}
