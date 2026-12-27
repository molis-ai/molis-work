import { arraySchema, objectSchema, serviceAction, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";
import { externalDocumentErrors, isHost, record, string, type DocumentLocation, type DocumentRequests, type DocumentSourceReading } from "../document-import.js";
import { catalogFallback } from "../fallback-text.js";
import type { ServiceActions } from "../service-actions.js";
import { accessFailures, cursor, jsonContentTypeHeader as headers, segment, str, stringSchema as text } from "./action-helpers.js";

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

function readFailure(status: number) {
  if (status === 99991672) return "scope_required";
  if (status === 99991679) return "forbidden";
  if (status === 99991661 || status === 99991663) return "reauth_required";
  return "upstream";
}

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

type Words = Pick<Parameters<typeof serviceAction>[1], "title" | "description" | "title_text" | "description_text">;

export function chatAndDocs(service_id: "feishu" | "lark", createScope: string,
  words: Record<"chats" | "history" | "read" | "send" | "reply" | "create", Words>): ServiceActions {
  // The tenant token reports no grants. The provider checks the app's chat, message history and document permissions.
  const account = { service_id, methods: ["token"] } as const;
  const chats = serviceAction(service_id + ".chat.list", {
    ...words.chats, account, effect: "read", result_items: { list: "items", id: "chat_id", title: "name" },
    input: objectSchema({ cursor }, []), output: objectSchema({ items: arraySchema(chat), next_cursor: cursor }),
  }, async (_, call) => {
    const page = await list("/open-apis/im/v1/chats", new URLSearchParams(), chat, call);
    return { ...page, items: page.items.map(({ chat_id, name }) => ({ chat_id, name })) };
  });

  const history = serviceAction(service_id + ".chat.messages", {
    ...words.history, account, effect: "read", result_items: { list: "items", id: "message_id" },
    input: objectSchema({ chat_id: str, cursor }, ["chat_id"]), output: objectSchema({ items: arraySchema(message), next_cursor: cursor }),
  }, async ({ chat_id }, call) => {
    // Newest first, as every chat here is read. The service answers oldest first unless asked.
    const page = await list("/open-apis/im/v1/messages",
      new URLSearchParams({ container_id_type: "chat", container_id: chat_id, sort_type: "ByCreateTimeDesc", page_size: "50" }), message, call);
    return { ...page, items: page.items.map(({ message_id, msg_type, body, create_time }) =>
      ({ message_id, msg_type, body: { content: body.content }, create_time })) };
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

  return { actions: [chats, history, read, post, respond, add], additional_scopes: [...scopes, createScope], scope_upgrade: "reconnect" };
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
