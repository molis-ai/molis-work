import { ActionError, arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const properties = { type: "object", additionalProperties: { type: "string" }, minProperties: 1 } as const;
const record = objectSchema({ id: str, properties: objectSchema({}) });
const receipt = objectSchema({ id: str });
const update = { ...objectSchema({ id: str, properties }), additionalProperties: false };
const batch = objectSchema({ inputs: { ...arraySchema(update), minItems: 1, maxItems: 1 } });
const result = objectSchema({ status: str, results: arraySchema(receipt) });

// HubSpot gives each CRM object its own endpoints and grants.
const objects = [
  { object: "contact", plural: "contacts",
    read: { title_text: { key: "hubspot.contact.read" }, description_text: { key: "hubspot.contact.read.description" } },
    create: { title_text: { key: "hubspot.contact.create" }, description_text: { key: "hubspot.contact.create.description" } },
    update: { title_text: { key: "hubspot.contact.update" }, description_text: { key: "hubspot.contact.update.description" } },
  },
  { object: "company", plural: "companies",
    read: { title_text: { key: "hubspot.company.read" }, description_text: { key: "hubspot.company.read.description" } },
    create: { title_text: { key: "hubspot.company.create" }, description_text: { key: "hubspot.company.create.description" } },
    update: { title_text: { key: "hubspot.company.update" }, description_text: { key: "hubspot.company.update.description" } },
  },
  { object: "deal", plural: "deals",
    read: { title_text: { key: "hubspot.deal.read" }, description_text: { key: "hubspot.deal.read.description" } },
    create: { title_text: { key: "hubspot.deal.create" }, description_text: { key: "hubspot.deal.create.description" } },
    update: { title_text: { key: "hubspot.deal.update" }, description_text: { key: "hubspot.deal.update.description" } },
  },
] as const;

const actions = objects.flatMap(({ object, plural, ...words }) => {
  const prefix = "hubspot." + object;
  const path = "/crm/v3/objects/" + plural;
  const account = { service_id: "hubspot", methods: ["oauth"] } as const;
  const scope = "crm.objects." + plural;
  const create = { method: "POST", path, definite_failures: {} } as const;
  const change = { method: "POST", path: path + "/batch/update", definite_failures: {} } as const;
  const write = { ...account, scopes: [scope + ".write"] };
  return [
    serviceAction(prefix + ".read", {
      title: "Read a " + object, description: "Read one HubSpot " + object + " by ID.",
      ...words.read,
      account: { ...account, scopes: [scope + ".read"] }, effect: "read",
      input: objectSchema({ id: { ...str, pattern: "^[0-9]+$" }, properties: arraySchema(str) }, ["id"]), output: record,
    }, async ({ id, properties }, { request }) => {
      const query = properties?.length ? "?" + new URLSearchParams({ properties: properties.join(",") }) : "";
      const { data } = await request(`${path}/${id}${query}`, { response: record });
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
    // The batch endpoint accepts the reviewed ID in the body. Only a completed result confirms the update.
    serviceAction(prefix + ".update", {
      title: "Update a " + object, description: "Update the supplied properties of one HubSpot " + object + " by ID.",
      ...words.update,
      account: { ...write, send: change }, effect: "external_send", input: batch, output: receipt,
    }, async (input, { request }) => {
      const { data } = await request(change.path, { method: change.method, headers: { "content-type": "application/json" },
        body: JSON.stringify(input), response: result });
      if (data.status !== "COMPLETE" || data.results.length !== 1 || data.results[0].id !== input.inputs[0].id)
        throw new ActionError("actions.outcome_unknown", "HubSpot update not confirmed", { text_key: "common.service.unknown" });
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
