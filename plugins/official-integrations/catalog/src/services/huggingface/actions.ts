import { arraySchema, objectSchema, serviceAction, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { cursor, segment, str, stringSchema as text } from "../action-helpers.js";

const account = { service_id: "huggingface", methods: ["oauth", "token"] } as const;
const entry = objectSchema({ id: str, downloads: { type: "integer" }, likes: { type: "integer" } });
const input = objectSchema({ query: str, cursor }, ["query"]);
const output = objectSchema({ items: arraySchema(entry), next_cursor: cursor });

async function find(kind: string, query: string, { request, cursor }: ServiceCall) {
  // Hub cursors are opaque and only returned in Link.
  const params = new URLSearchParams({ search: query, expand: "downloads" });
  params.append("expand", "likes");
  const after = cursor.read();
  if (after) params.set("cursor", after);
  const { data, nextCursor } = await request("/api/" + kind + "?" + params, { response: arraySchema(entry) });
  return { items: data.map(({ id, downloads, likes }) => ({ id, downloads, likes })), next_cursor: nextCursor ? cursor.next(nextCursor) : null };
}

const models = serviceAction("huggingface.model.search", {
  title: "Hugging Face · Search models", description: "Find matching Hugging Face models.",
  title_text: { key: "huggingface.model.search" }, description_text: { key: "huggingface.model.search.help" },
  account: { ...account, cursor: { link: "cursor" } }, effect: "read", finds: true, result_items: { list: "items", id: "id", title: "id" }, input, output,
}, ({ query }, call) => find("models", query, call));

const datasets = serviceAction("huggingface.dataset.search", {
  title: "Hugging Face · Search datasets", description: "Find matching Hugging Face datasets.",
  title_text: { key: "huggingface.dataset.search" }, description_text: { key: "huggingface.dataset.search.help" },
  account: { ...account, cursor: { link: "cursor" } }, effect: "read", finds: true, result_items: { list: "items", id: "id", title: "id" }, input, output,
}, ({ query }, call) => find("datasets", query, call));

const readme = serviceAction("huggingface.readme.read", {
  title: "Read a Hugging Face README", description: "Read the main README of a model or dataset.",
  title_text: { key: "huggingface.readme.read" }, description_text: { key: "huggingface.readme.read.help" },
  account: { ...account, response: "text" }, effect: "read",
  input: objectSchema({ kind: { type: "string", enum: ["models", "datasets"] }, owner: segment, name: segment }, ["kind", "name"]),
  output: objectSchema({ text }),
}, async ({ kind, owner, name }, { request }) => {
  const path = (kind === "datasets" ? "/datasets" : "") + (owner ? "/" + encodeURIComponent(owner) : "") + "/" + encodeURIComponent(name);
  const { data } = await request(path + "/raw/main/README.md", { response: text });
  return { text: data };
});

export default { actions: [models, datasets, readme] } satisfies ServiceActions;
