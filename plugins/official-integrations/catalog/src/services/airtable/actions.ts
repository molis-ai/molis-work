import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { cursor, idReceiptSchema as receipt, requestFailures, segment, str } from "../action-helpers.js";

const account = { service_id: "airtable", methods: ["oauth", "token"] } as const;
const field = objectSchema({ id: str, name: str, type: str });
const table = objectSchema({ id: str, name: str, fields: arraySchema(field) });
const record = objectSchema({ id: str, createdTime: str, fields: objectSchema({}) });
// A copied base keeps the ids of its tables and records, so each says which base it is from.
const inBase = <P extends { readonly properties: object; readonly required: readonly string[] }>(item: P) => objectSchema({ base: str, ...item.properties } as { base: typeof str } & P["properties"], ["base", ...item.required]);
const rows = { ...account, scopes: ["data.records:read"] };
const path = (base: string, table: string) => "/v0/" + encodeURIComponent(base) + "/" + encodeURIComponent(table);

const tables = serviceAction("airtable.table.list", {
  title: "Airtable · List tables", description: "List the tables and field types in an Airtable base.",
  title_text: { key: "airtable.table.list" }, description_text: { key: "airtable.table.list.help" },
  account: { ...account, scopes: ["schema.bases:read"] }, effect: "read", result_items: { list: "items", id: ["base", "id"], title: "name" },
  input: objectSchema({ base: segment, cursor }, ["base"]), output: objectSchema({ items: arraySchema(inBase(table)), next_cursor: cursor }),
}, async ({ base }, { request, cursor }) => {
  const offset = cursor.read();
  const url = "/v0/meta/bases/" + encodeURIComponent(base) + "/tables" + (offset ? "?offset=" + encodeURIComponent(offset) : "");
  const { data } = await request(url, { response: objectSchema({ tables: arraySchema(table), offset: str }, ["tables"]) });
  return { items: data.tables.map(({ id, name, fields }) => ({ base, id, name, fields: fields.map(({ id, name, type }) => ({ id, name, type })) })),
    next_cursor: data.offset ? cursor.next(data.offset) : null };
});

const records = serviceAction("airtable.record.list", {
  title: "Airtable · Find records", description: "List records in an Airtable table, optionally filtered by formula.",
  title_text: { key: "airtable.record.list" }, description_text: { key: "airtable.record.list.help" },
  account: rows, effect: "read", result_items: { list: "items", id: ["base", "id"] }, input: objectSchema({ base: segment, table: segment, formula: str, cursor }, ["base", "table"]),
  output: objectSchema({ items: arraySchema(inBase(record)), next_cursor: cursor }),
}, async ({ base, table, formula }, { request, cursor }) => {
  const params = new URLSearchParams();
  const offset = cursor.read();
  if (offset) params.set("offset", offset);
  if (formula) params.set("filterByFormula", formula);
  const { data } = await request(path(base, table) + "?" + params, {
    response: objectSchema({ records: arraySchema(record), offset: str }, ["records"]),
  });
  return { items: data.records.map(({ id, createdTime, fields }) => ({ base, id, createdTime, fields })),
    next_cursor: data.offset ? cursor.next(data.offset) : null };
});

const read = serviceAction("airtable.record.read", {
  title: "Airtable · Read a record", description: "Read one Airtable record by ID.",
  title_text: { key: "airtable.record.read" }, description_text: { key: "airtable.record.read.help" },
  account: rows, effect: "read", input: objectSchema({ base: segment, table: segment, id: segment }), output: record,
}, async ({ base, table, id }, { request, refuse }) => {
  const { data } = await request(path(base, table) + "/" + encodeURIComponent(id), { response: record });
  if (data.id !== id) return refuse("upstream");
  return { id: data.id, createdTime: data.createdTime, fields: data.fields };
});

const definite_failures = { ...requestFailures, 422: "invalid" } as const;
const writer = { ...account, scopes: ["data.records:write"] };
const fields = { ...objectSchema({}), minProperties: 1 };
const post = { method: "POST", path: "/v0/{base}/{table}", definite_failures } as const;
const create = serviceAction("airtable.record.create", {
  title: "Airtable · Create a record", description: "Create a record with the supplied fields in an Airtable table.",
  title_text: { key: "airtable.record.create" }, description_text: { key: "airtable.record.create.help" },
  account: { ...writer, send: post }, effect: "external_send",
  input: objectSchema({ base: segment, table: segment, fields }), output: receipt,
}, async ({ fields }, { request }) => {
  const { data } = await request(post.path, { method: post.method, headers: { "content-type": "application/json" },
    body: JSON.stringify({ fields }), response: receipt });
  return { id: data.id };
});

const patch = { method: "PATCH", path: "/v0/{base}/{table}/{id}", definite_failures } as const;
const update = serviceAction("airtable.record.update", {
  title: "Airtable · Edit a record", description: "Update only the supplied fields of one Airtable record.",
  title_text: { key: "airtable.record.update" }, description_text: { key: "airtable.record.update.help" },
  account: { ...writer, send: patch }, effect: "external_send",
  input: objectSchema({ base: segment, table: segment, id: segment, fields }), output: receipt,
}, async ({ id, fields }, { request, refuse }) => {
  const { data } = await request(patch.path, { method: patch.method, headers: { "content-type": "application/json" },
    body: JSON.stringify({ fields }), response: receipt });
  if (data.id !== id) return refuse();
  return { id: data.id };
});

export default { actions: [tables, records, read, create, update], additional_scopes: ["data.records:write"], scope_upgrade: "reconnect" } satisfies ServiceActions;
