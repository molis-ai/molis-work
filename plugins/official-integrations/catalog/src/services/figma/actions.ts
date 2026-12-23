import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { idReceiptSchema as receipt, segment, str } from "../action-helpers.js";

const account = { service_id: "figma", methods: ["oauth", "token"] } as const;
const node = objectSchema({ id: str, name: { type: "string" }, type: str });
const file = objectSchema({ name: str, document: objectSchema({ ...node.properties, children: arraySchema(node) }) });
const structure = serviceAction("figma.file.read", {
  title: "Read a Figma file’s structure", description: "Read a Figma file's document tree. Set depth to limit how many levels to retrieve.",
  title_text: { key: "figma.file.read" }, description_text: { key: "figma.file.read.description" },
  account: { ...account, scopes: ["file_content:read"] }, effect: "read",
  input: objectSchema({ file_key: segment, depth: { type: "integer", minimum: 1 } }, ["file_key"]), output: file,
}, async ({ file_key, depth }, { request }) => {
  const query = depth ? "?depth=" + depth : "";
  const { data } = await request(`/v1/files/${encodeURIComponent(file_key)}${query}`, { response: file });
  return { name: data.name, document: data.document };
});

const comment = objectSchema({ id: str, message: { type: "string" }, created_at: str, user: objectSchema({ handle: str }) });
const comments = objectSchema({ comments: arraySchema(comment) });
const list = serviceAction("figma.comment.list", {
  title: "Read Figma comments", description: "Read the comments on a Figma file.",
  title_text: { key: "figma.comment.list" }, description_text: { key: "figma.comment.list.description" },
  account: { ...account, scopes: ["file_comments:read"] }, effect: "read", result_items: { list: "comments", id: "id" },
  input: objectSchema({ file_key: segment }), output: comments,
}, async ({ file_key }, { request }) => {
  const { data } = await request(`/v1/files/${encodeURIComponent(file_key)}/comments`, { response: comments });
  return { comments: data.comments.map(({ id, message, created_at, user }) => ({ id, message, created_at, user: { handle: user.handle } })) };
});

const send = { method: "POST", path: "/v1/files/{file_key}/comments",
  definite_failures: { 400: "invalid", 401: "reauth_required", 403: "reauth_required", 404: "not_found", 429: "rate_limited" } } as const;
const scopes = ["file_comments:write"];
const post = serviceAction("figma.comment.create", {
  title: "Post a Figma comment", description: "Post a comment on the selected Figma file.",
  title_text: { key: "figma.comment.create" }, description_text: { key: "figma.comment.create.help" },
  account: { service_id: "figma", methods: ["oauth", "token"], scopes, send }, effect: "external_send",
  input: objectSchema({ file_key: segment, message: str }), output: receipt,
}, async ({ message }, { request }) => {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify({ message }), response: receipt });
  return { id: data.id };
});

export default { actions: [structure, list, post], additional_scopes: scopes, scope_upgrade: "reconnect" } satisfies ServiceActions;
