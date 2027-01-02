import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { cursor, definite_failures, idReceiptSchema as receipt, str } from "../action-helpers.js";

const properties = { type: "object", additionalProperties: { type: "string" }, minProperties: 1 } as const;
const record = objectSchema({ id: str, properties: objectSchema({}) });
const total = { type: "integer", minimum: 0 } as const;
const page = objectSchema({ total, results: arraySchema(record), paging: objectSchema({ next: objectSchema({ after: str }) }) },
  ["total", "results"]);
const failures = { ...definite_failures, 409: "invalid" } as const;
const update = { ...objectSchema({ id: str, properties }), additionalProperties: false };
const batch = objectSchema({ inputs: { ...arraySchema(update), minItems: 1, maxItems: 1 } });
const result = objectSchema({ status: str, results: arraySchema(receipt) });

// HubSpot gives each CRM object its own endpoints and grants.
const objects = [
  { object: "contact", plural: "contacts",
    fields: ["firstname", "lastname", "email"], named: "email",
    search: { title_text: { key: "hubspot.contact.search" }, description_text: { key: "hubspot.contact.search.description" } },
    read: { title_text: { key: "hubspot.contact.read" }, description_text: { key: "hubspot.contact.read.description" } },
    create: { title_text: { key: "hubspot.contact.create" }, description_text: { key: "hubspot.contact.create.description" } },
    update: { title_text: { key: "hubspot.contact.update" }, description_text: { key: "hubspot.contact.update.description" } },
  },
  { object: "company", plural: "companies",
    fields: ["name", "domain"], named: "name",
    search: { title_text: { key: "hubspot.company.search" }, description_text: { key: "hubspot.company.search.description" } },
    read: { title_text: { key: "hubspot.company.read" }, description_text: { key: "hubspot.company.read.description" } },
    create: { title_text: { key: "hubspot.company.create" }, description_text: { key: "hubspot.company.create.description" } },
    update: { title_text: { key: "hubspot.company.update" }, description_text: { key: "hubspot.company.update.description" } },
  },
  { object: "deal", plural: "deals",
    fields: ["dealname"], named: "dealname",
    search: { title_text: { key: "hubspot.deal.search" }, description_text: { key: "hubspot.deal.search.description" } },
    read: { title_text: { key: "hubspot.deal.read" }, description_text: { key: "hubspot.deal.read.description" } },
    create: { title_text: { key: "hubspot.deal.create" }, description_text: { key: "hubspot.deal.create.description" } },
    update: { title_text: { key: "hubspot.deal.update" }, description_text: { key: "hubspot.deal.update.description" } },
  },
] as const;

const actions = objects.flatMap(({ object, plural, fields, named, ...words }) => {
  const prefix = "hubspot." + object;
  // The source uses v3 for its GET list. Its path must remain separate from the reserved create endpoint.
  const path = "/crm/objects/2026-09/" + plural;
  const account = { service_id: "hubspot", methods: ["oauth", "token"] } as const;
  const scope = "crm.objects." + plural;
  const read = { ...account, scopes: [scope + ".read"] };
  const post = { path: path + "/search", fixed: { properties: fields }, parameters: ["query", "after"], cursor_parameter: "after" };
  const create = { method: "POST", path, definite_failures: failures } as const;
  const change = { method: "POST", path: path + "/batch/update", definite_failures: failures } as const;
  const write = { ...account, methods: ["oauth", "token"], scopes: [scope + ".write"] } as const;
  return [
    serviceAction(prefix + ".search", {
      title: "Search " + plural, description: "Search HubSpot " + plural + " by keyword.",
      ...words.search, account: { ...read, post }, effect: "read", finds: true, result_items: { list: "items", id: "id", title: "properties." + named },
      input: objectSchema({ query: str, cursor }, ["query"]),
      // The search always asks for these fields. HubSpot answers null for an empty one.
      output: objectSchema({ items: arraySchema(objectSchema({ id: str, properties: objectSchema(Object.fromEntries(fields.map(field => [field, cursor])), []) })), next_cursor: cursor, more: { type: "boolean" }, total }),
    }, async ({ query }, { request, cursor, refuse }) => {
      const after = cursor.read();
      const { data } = await request(post.path, { parameters: { query, ...(after && { after }) }, response: page });
      // HubSpot stops paging at 10,000 matches.
      const next = data.paging?.next.after;
      if (next && (!/^[0-9]+$/u.test(next) || Number(next) <= Number(after ?? 0))) return refuse("upstream");
      return { items: data.results.map(({ id, properties }) => ({ id,
        properties: Object.fromEntries(fields.filter(field => Object.hasOwn(properties, field)).map(field => [field, Reflect.get(properties, field)])) })), total: data.total,
        next_cursor: next && Number(next) < 10_000 ? cursor.next(next) : null, more: !!next || data.total > 10_000 };
    }),
    serviceAction(prefix + ".read", {
      title: "Read a " + object, description: "Read one HubSpot " + object + " by ID.",
      ...words.read,
      account: read, effect: "read",
      input: objectSchema({ id: { ...str, pattern: "^[0-9]+$" }, properties: arraySchema(str) }, ["id"]), output: record,
    }, async ({ id, properties }, { request, refuse }) => {
      const query = properties?.length ? "?" + new URLSearchParams({ properties: properties.join(",") }) : "";
      const { data } = await request(`${path}/${id}${query}`, { response: record });
      if (data.id !== id) return refuse("upstream");
      return { id: data.id, properties: data.properties };
    }),
    serviceAction(prefix + ".create", {
      title: "Create a " + object, description: "Create a HubSpot " + object + " with the supplied properties.",
      ...words.create,
      account: { ...write, send: create }, effect: "external_send", input: objectSchema({ properties }), output: receipt,
    }, async (input, { request }) => {
      const { data } = await request(path, { method: create.method, headers: { "content-type": "application/json" },
        body: JSON.stringify(input), response: receipt });
      return { id: data.id };
    }),
    // Keep the single-record GET and search paths available after a grant upgrade.
    serviceAction(prefix + ".update", {
      title: "Update a " + object, description: "Update the supplied properties of one HubSpot " + object + " by ID.",
      ...words.update,
      account: { ...write, send: change }, effect: "external_send", input: batch, output: receipt,
    }, async (input, { request, refuse }) => {
      const { data } = await request(change.path, { method: change.method, headers: { "content-type": "application/json" },
        body: JSON.stringify(input), response: result });
      if (data.status !== "COMPLETE" || data.results.length !== 1 || data.results[0].id !== input.inputs[0].id) return refuse();
      return { id: data.results[0].id };
    }),
  ];
});

export default {
  actions,
  additional_scopes: ["crm.objects.contacts.write", "crm.objects.companies.read", "crm.objects.companies.write",
    "crm.objects.deals.read", "crm.objects.deals.write"],
  scope_upgrade: "reconnect",
} satisfies ServiceActions;
