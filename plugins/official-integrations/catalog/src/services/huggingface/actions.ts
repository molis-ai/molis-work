import { arraySchema, objectSchema, serviceAction, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const segment = { ...str, pattern: "^(?!\\.{1,2}$)[^/]+$" } as const;
const account = { service_id: "huggingface", methods: ["oauth", "token"] } as const;
const entry = objectSchema({ id: str, downloads: { type: "integer" }, likes: { type: "integer" } });
const input = objectSchema({ query: str });
const output = objectSchema({ items: arraySchema(entry), has_more: { type: "boolean" } });

async function find(kind: string, query: string, { request }: ServiceCall) {
  // Hub cursors are opaque and only returned in Link.
  const params = new URLSearchParams({ search: query, expand: "downloads" });
  params.append("expand", "likes");
  const { data, hasNext } = await request("/api/" + kind + "?" + params, { response: arraySchema(entry) });
  return { items: data.map(({ id, downloads, likes }) => ({ id, downloads, likes })), has_more: hasNext };
}

const models = serviceAction("huggingface.model.search", {
  title: "Hugging Face · Search models", description: "Find the first page of matching Hugging Face models.",
  title_text: { key: "huggingface.model.search" }, description_text: { key: "huggingface.model.search.help" },
  account, effect: "read", input, output,
}, ({ query }, call) => find("models", query, call));

const datasets = serviceAction("huggingface.dataset.search", {
  title: "Hugging Face · Search datasets", description: "Find the first page of matching Hugging Face datasets.",
  title_text: { key: "huggingface.dataset.search" }, description_text: { key: "huggingface.dataset.search.help" },
  account, effect: "read", input, output,
}, ({ query }, call) => find("datasets", query, call));

const card = objectSchema({ id: str, cardData: objectSchema({}), description: { type: "string" } }, ["id"]);

const read = serviceAction("huggingface.card.read", {
  title: "Hugging Face · Read a repository card", description: "Read model or dataset card metadata and the dataset description when available.",
  title_text: { key: "huggingface.card.read" }, description_text: { key: "huggingface.card.read.help" },
  account, effect: "read",
  input: objectSchema({ kind: { type: "string", enum: ["models", "datasets"] }, owner: segment, name: segment }, ["kind", "name"]),
  output: card,
}, async ({ kind, owner, name }, { request }) => {
  const path = (owner ? encodeURIComponent(owner) + "/" : "") + encodeURIComponent(name);
  const params = new URLSearchParams({ expand: "cardData" });
  if (kind === "datasets") params.append("expand", "description");
  const { data: { id, cardData, description } } = await request(`/api/${kind}/${path}?${params}`, { response: card });
  return { id, ...(cardData && { cardData }), ...(description !== undefined && { description }) };
});

const text = { type: "string" } as const;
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

export default { actions: [models, datasets, read, readme] } satisfies ServiceActions;
