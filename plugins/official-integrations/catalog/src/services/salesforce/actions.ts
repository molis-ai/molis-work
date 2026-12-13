import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const name = { ...str, pattern: "^[A-Za-z][A-Za-z0-9_]*$" };
const id = { ...str, pattern: "^[A-Za-z0-9]{15}([A-Za-z0-9]{3})?$" };
const fields = { ...arraySchema(name), minItems: 1 };
const cursor = { type: ["string", "null"] } as const;
const account = { service_id: "salesforce", methods: ["oauth"], scopes: ["api"] } as const;
const base = "/services/data/v60.0";
const record = objectSchema({ Id: str });
const select = (fields: readonly string[]) => [...new Set(["Id", ...fields])].join(",");

const search = serviceAction("salesforce.record.search", {
  title: "Search records", description: "Search one Salesforce object by keyword and select fields by API name.",
  title_text: { key: "salesforce.record.search" }, description_text: { key: "salesforce.record.search.description" },
  account, effect: "read", input: objectSchema({ query: str, object: name, fields, cursor }, ["query", "object"]),
  output: objectSchema({ items: arraySchema(record), next_cursor: cursor, incomplete: { type: "boolean" } }),
}, async ({ query, object, fields }, { request, cursor }) => {
  // Parameterized Search allows an offset up to 2,000. Request one more record to detect continuation.
  const offset = Number(cursor.read() ?? 0);
  const params = new URLSearchParams({ q: query, sobject: object, fields: select(fields ?? []),
    offset: String(offset), defaultLimit: "51" });
  const { data } = await request(`${base}/parameterizedSearch/?${params}`, { response: objectSchema({ searchRecords: arraySchema(record) }) });
  const more = data.searchRecords.length > 50;
  return { items: data.searchRecords.slice(0, 50), next_cursor: more && offset < 2000 ? cursor.next(String(offset + 50)) : null,
    incomplete: more && offset === 2000 };
});

const read = serviceAction("salesforce.record.read", {
  title: "Read a record", description: "Read a Salesforce record by object API name and record ID.",
  title_text: { key: "salesforce.record.read" }, description_text: { key: "salesforce.record.read.description" },
  account, effect: "read", input: objectSchema({ object: name, id, fields }, ["object", "id"]), output: record,
}, async ({ object, id, fields }, { request }) => {
  const query = fields ? "?" + new URLSearchParams({ fields: select(fields) }) : "";
  return (await request(`${base}/sobjects/${object}/${id}${query}`, { response: record })).data;
});

// A single CRM record in an sObject collection keeps the approved destination and fields in the JSON body.
const attributes = { ...objectSchema({ type: { type: "string", enum: ["Account", "Contact", "Lead", "Opportunity", "Case", "Task"] } }),
  additionalProperties: false };
const receipt = objectSchema({ id: str });
const result = objectSchema({ success: { type: "boolean" }, errors: arraySchema(objectSchema({ statusCode: str })) });
const results = { ...arraySchema(result), minItems: 1, maxItems: 1 } as const;
// The collection endpoint can reject an individual record even with HTTP 200.
const definite_failures = {
  "400": "invalid", "401": "reauth_required", "403": "forbidden", "429": "rate_limited",
  INVALID_FIELD: "invalid", REQUIRED_FIELD_MISSING: "invalid", FIELD_CUSTOM_VALIDATION_EXCEPTION: "invalid",
  DUPLICATE_VALUE: "invalid", INSUFFICIENT_ACCESS_OR_READONLY: "forbidden",
} as const;
function save(method: "POST" | "PATCH", title: string, description: string) {
  const create = method === "POST";
  const send = { method, path: base + "/composite/sobjects", definite_failures };
  const item = create ? objectSchema({ attributes }) : objectSchema({ attributes, Id: id });
  const records = arraySchema({ ...item, additionalProperties: { type: ["string", "boolean", "number", "null"] } });
  return serviceAction(create ? "salesforce.record.create" : "salesforce.record.update", {
    title, description,
    title_text: { key: create ? "salesforce.record.create" : "salesforce.record.update" },
    description_text: { key: create ? "salesforce.record.create.description" : "salesforce.record.update.description" },
    account: { ...account, methods: ["oauth", "token"], send }, effect: "external_send",
    input: objectSchema({ records: { ...records, minItems: 1, maxItems: 1 } }), output: receipt,
  }, async (input, { request, refuse }) => {
    const { data: [result] } = await request(send.path, { method, headers: { "content-type": "application/json" },
      body: JSON.stringify(input), response: results });
    if (!result.success) return refuse(result.errors[0]?.statusCode);
    if (!("id" in result) || typeof result.id !== "string" || !result.id) return refuse();
    return { id: result.id };
  });
}

export default { actions: [search, read,
  save("POST", "Create a record", "Create one Salesforce CRM record with the supplied fields."),
  save("PATCH", "Update a record", "Update the supplied fields of one Salesforce CRM record by ID."),
] } satisfies ServiceActions;
