import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { accessFailures, cursor, idReceiptSchema as receipt, str } from "../action-helpers.js";

const name = { ...str, pattern: "^[A-Za-z][A-Za-z0-9_]*$" };
const id = { ...str, pattern: "^[A-Za-z0-9]{15}([A-Za-z0-9]{3})?$" };
const fields = { ...arraySchema(name), minItems: 1 };
const account = { service_id: "salesforce", methods: ["oauth", "token"], scopes: ["api"] } as const;
const base = "/services/data/v60.0";
const record = objectSchema({ Id: str });
const select = (fields: readonly string[]) => [...new Set(["Id", ...fields])].join(",");

/** The short form is case-sensitive. The API may return the corresponding 18-character ID. */
function sameRecord(asked: string, received: string) {
  if (asked.length === 18 && received.length === 18) return asked.toLowerCase() === received.toLowerCase();
  return (received.length === 15 || received.length === 18) && asked.slice(0, 15) === received.slice(0, 15);
}

const search = serviceAction("salesforce.record.search", {
  title: "Search records", description: "Search one Salesforce object by keyword and select fields by API name. Salesforce returns at most 250 records for most searches and 2,000 for some. When the list ends exactly there, more is true and the rest cannot be read: narrow the search.",
  title_text: { key: "salesforce.record.search" }, description_text: { key: "salesforce.record.search.description" },
  account, effect: "read", finds: true, result_items: { list: "items", id: "Id" }, input: objectSchema({ query: str, object: name, fields, cursor }, ["query", "object"]),
  output: objectSchema({ items: arraySchema(record), next_cursor: cursor, more: { type: "boolean" } }),
}, async ({ query, object, fields }, { request, cursor }) => {
  // Parameterized Search allows an offset up to 2,000. Request one more record to detect continuation.
  const offset = Number(cursor.read() ?? 0);
  const params = new URLSearchParams({ q: query, sobject: object, fields: select(fields ?? []),
    offset: String(offset), defaultLimit: "51" });
  const { data } = await request(`${base}/parameterizedSearch/?${params}`, { response: objectSchema({ searchRecords: arraySchema(record) }) });
  // Salesforce also returns at most 250 records of one object, or 2,000 in some searches, and does not say that it stopped there. A list
  // that ends exactly there may have been cut.
  const further = data.searchRecords.length > 50, found = offset + data.searchRecords.length;
  return { items: data.searchRecords.slice(0, 50), next_cursor: further && offset < 2000 ? cursor.next(String(offset + 50)) : null,
    more: further || found === 250 || found === 2000 };
});

const read = serviceAction("salesforce.record.read", {
  title: "Read a record", description: "Read a Salesforce record by object API name and record ID.",
  title_text: { key: "salesforce.record.read" }, description_text: { key: "salesforce.record.read.description" },
  account, effect: "read", input: objectSchema({ object: name, id, fields }, ["object", "id"]), output: record,
}, async ({ object, id, fields }, { request, refuse }) => {
  const query = fields ? "?" + new URLSearchParams({ fields: select(fields) }) : "";
  const { data } = await request(`${base}/sobjects/${object}/${id}${query}`, { response: record });
  if (!sameRecord(id, data.Id)) return refuse("upstream");
  return data;
});

// A single CRM record in an sObject collection keeps the approved destination and fields in the JSON body.
const attributes = { ...objectSchema({ type: { type: "string", enum: ["Account", "Contact", "Lead", "Opportunity", "Case", "Task"] } }),
  additionalProperties: false };
const result = objectSchema({ success: { type: "boolean" }, errors: arraySchema(objectSchema({ statusCode: str })) });
const results = { ...arraySchema(result), minItems: 1, maxItems: 1 } as const;
// The collection endpoint can reject an individual record even with HTTP 200.
const definite_failures = {
  ...accessFailures,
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
    if (result.errors.length || !("id" in result) || typeof result.id !== "string" || !result.id) return refuse();
    if (!create) {
      const row = input.records[0]!;
      if (!("Id" in row) || typeof row.Id !== "string" || !sameRecord(row.Id, result.id)) return refuse();
    }
    return { id: result.id };
  });
}

export default { actions: [search, read,
  save("POST", "Create a record", "Create one Salesforce CRM record with the supplied fields."),
  save("PATCH", "Update a record", "Update the supplied fields of one Salesforce CRM record by ID."),
] } satisfies ServiceActions;
