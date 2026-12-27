import { arraySchema, objectSchema, serviceAction, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { accessFailures, cursor, str } from "../action-helpers.js";

const id = { ...str, pattern: "^[0-9]+$" };
const account = { service_id: "x", methods: ["oauth", "token"], scopes: ["tweet.read", "users.read"] } as const;
const post = objectSchema({ id: str, text: str });
const wire = objectSchema({ ...post.properties, note_tweet: objectSchema({ text: str }), edit_history_tweet_ids: arraySchema(str) }, ["id", "text"]);
// An edit gives a post a new id; the first one stays the same.
const found = objectSchema({ ...post.properties, first_id: str });
// X returns only the beginning of a long post in text.
function whole({ id, text, note_tweet }: InferActionInput<typeof wire>) {
  return { id, text: note_tweet?.text ?? text };
}

const search = serviceAction("x.post.search", {
  title: "Search recent posts", description: "Search X posts from the past seven days.",
  title_text: { key: "x.post.search" }, description_text: { key: "x.post.search.description" },
  account, effect: "read", finds: true, result_items: { list: "items", id: "first_id", title: "text" }, input: objectSchema({ query: str, cursor }, ["query"]),
  output: objectSchema({ items: arraySchema(found), next_cursor: cursor }),
}, async ({ query }, { request, cursor, refuse }) => {
  const params = new URLSearchParams({ query, "tweet.fields": "note_tweet" });
  const next = cursor.read();
  if (next) params.set("next_token", next);
  const meta = objectSchema({ result_count: { type: "integer", minimum: 0 }, next_token: str }, ["result_count"]);
  const { data } = await request(`/2/tweets/search/recent?${params}`, {
    response: objectSchema({ data: arraySchema(wire), meta }, ["meta"]),
  });
  const items = data.data ?? [];
  if (items.length !== data.meta.result_count) return refuse("upstream");
  return { items: items.map(item => ({ ...whole(item), first_id: item.edit_history_tweet_ids?.[0] ?? item.id })), next_cursor: data.meta.next_token ? cursor.next(data.meta.next_token) : null };
});

const read = serviceAction("x.post.read", {
  title: "Read a post", description: "Read the full text of an X post by ID.",
  title_text: { key: "x.post.read" }, description_text: { key: "x.post.read.description" },
  account, effect: "read", input: objectSchema({ id }), output: post,
}, async ({ id }, { request, refuse }) => {
  const { data } = await request(`/2/tweets/${id}?tweet.fields=note_tweet`, { response: objectSchema({ data: wire }) });
  if (data.data.id !== id && !data.data.edit_history_tweet_ids?.includes(id)) return refuse("upstream");
  return whole(data.data);
});

const send = { method: "POST", path: "/2/tweets",
  definite_failures: accessFailures } as const;
const additional_scopes = ["tweet.write"];
const publish = serviceAction("x.post.publish", {
  title: "Post or reply on X", description: "Publish text on X or reply to the specified post.",
  title_text: { key: "x.post.publish" }, description_text: { key: "x.post.publish.description" },
  account: { ...account, methods: ["oauth", "token"], scopes: [...account.scopes, ...additional_scopes], send }, effect: "external_send",
  input: objectSchema({ text: str, reply: { ...objectSchema({ in_reply_to_tweet_id: id }), additionalProperties: false } }, ["text"]),
  output: objectSchema({ id: str }),
}, async (input, { request }) => {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(input), response: objectSchema({ data: objectSchema({ id: str }) }) });
  return { id: data.data.id };
});

export default { actions: [search, read, publish], additional_scopes, scope_upgrade: "reconnect" } satisfies ServiceActions;
