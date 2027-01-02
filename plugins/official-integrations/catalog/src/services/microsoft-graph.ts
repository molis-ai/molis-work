import { MATERIAL_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { arraySchema, isRecord, objectSchema, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";
import { cursor, definite_failures, str } from "./action-helpers.js";
import { CatalogLiveError } from "../http.js";

// Graph returns an absolute nextLink. Carry only its paging parameter into the same request.
export function graphQuery(call: ServiceCall, fields: Record<string, string>) {
  const params = new URLSearchParams(fields);
  const page = call.cursor.read();
  if (page) for (const [key, value] of new URLSearchParams(page)) params.set(key, value);
  return params;
}

export function graphNext(call: ServiceCall, link?: string) {
  if (!link) return null;
  if (!URL.canParse(link)) return call.refuse("upstream");
  for (const [key, value] of new URL(link).searchParams) {
    if (value && ["$skip", "$skiptoken"].includes(key.toLowerCase())) {
      return call.cursor.next(new URLSearchParams({ [key]: value }).toString());
    }
  }
  return call.refuse("upstream");
}

/** The paging parameter of a source's next page, as `graphNext` carries it for an action. Empty on the last page. */
export function graphPage(json: unknown): string {
  const link = isRecord(json) ? json["@odata.nextLink"] : undefined;
  if (link == null || link === "") return "";
  if (typeof link === "string" && URL.canParse(link)) {
    for (const [key, value] of new URL(link).searchParams) {
      if (value && ["$skip", "$skiptoken"].includes(key.toLowerCase())) return new URLSearchParams({ [key]: value }).toString();
    }
  }
  throw new CatalogLiveError("provider", undefined, "Graph returned an unusable next link");
}

export const file = objectSchema({ id: str, name: str, webUrl: str });
const item = objectSchema({ ...file.properties, file: objectSchema({}) }, file.required);
const response = objectSchema({ value: arraySchema(item), "@odata.nextLink": str }, ["value"]);
export const uploadFile = { oneOf: [MATERIAL_REF_SCHEMA, { ...ARTIFACT_REFERENCE_SCHEMA, additionalProperties: false }] };
// Graph replaces the existing file by default. Request a new name on every conflict.
export function upload(path: string) {
  return { method: "PUT", path: path + "?%40microsoft.graph.conflictBehavior=rename",
    upload: { field: "file", content_type: "application/octet-stream" }, definite_failures } as const;
}
export const filePage = objectSchema({ items: arraySchema(file), next_cursor: cursor });

export async function searchDrive(call: ServiceCall, drive: string, query: string) {
  // In an OData string literal a single quote is doubled.
  const term = encodeURIComponent(query.replaceAll("'", "''")).replaceAll("'", "%27");
  const params = graphQuery(call, { $select: "id,name,webUrl,file" });
  const { data } = await call.request(`/v1.0/${drive}/root/search(q='${term}')?${params}`, { response });
  return { items: data.value.filter(row => row.file).map(({ id, name, webUrl }) => ({ id, name, webUrl })),
    next_cursor: graphNext(call, data["@odata.nextLink"]) };
}
