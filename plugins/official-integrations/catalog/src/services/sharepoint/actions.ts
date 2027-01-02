import { objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { file, filePage, searchDrive, upload, uploadFile } from "../microsoft-graph.js";
import { cursor, definite_failures, segment, str } from "../action-helpers.js";

const account = { service_id: "sharepoint", methods: ["oauth", "token"] } as const;
const search = serviceAction("sharepoint.file.search", {
  title: "Search SharePoint files", description: "Search the default document library of a SharePoint site by site ID.",
  title_text: { key: "sharepoint.file.search" }, description_text: { key: "sharepoint.file.search.description" },
  account: { ...account, scopes: ["Sites.Read.All"] }, effect: "read", finds: true, result_items: { list: "items", id: "id", title: "name" },
  input: objectSchema({ siteId: segment, query: str, cursor }, ["siteId", "query"]), output: filePage,
}, ({ siteId, query }, call) => searchDrive(call, `sites/${encodeURIComponent(siteId)}/drive`, query));

const scopes = ["Files.ReadWrite.All"];
const put = upload("/v1.0/sites/{siteId}/drive/root:/Upload.bin:/content");
const create = serviceAction("sharepoint.file.upload", {
  title: "Upload a file to SharePoint", description: "Save the selected file as Upload.bin in the drive root. Graph assigns a new name on conflict.",
  title_text: { key: "sharepoint.file.upload" }, description_text: { key: "sharepoint.file.upload.description" },
  account: { ...account, scopes, send: put }, effect: "external_send",
  input: objectSchema({ siteId: segment, file: uploadFile }), output: file,
}, async (_, { request }) => {
  const { data } = await request(put.path, { method: put.method, response: file });
  return { id: data.id, name: data.name, webUrl: data.webUrl };
});

const send = { method: "PATCH", path: "/v1.0/sites/{siteId}/drive/items/{itemId}", definite_failures } as const;
const rename = serviceAction("sharepoint.file.rename", {
  title: "Rename a SharePoint file", description: "Change the file name in its current SharePoint folder.",
  title_text: { key: "sharepoint.file.rename" }, description_text: { key: "sharepoint.file.rename.description" },
  account: { ...account, scopes, send }, effect: "external_send",
  input: objectSchema({ siteId: segment, itemId: segment, name: str }), output: file,
}, async ({ itemId, name }, { request, refuse }) => {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }), response: file });
  if (data.id !== itemId) return refuse();
  return { id: data.id, name: data.name, webUrl: data.webUrl };
});

export default { actions: [search, create, rename], additional_scopes: scopes, scope_upgrade: "incremental" } satisfies ServiceActions;
