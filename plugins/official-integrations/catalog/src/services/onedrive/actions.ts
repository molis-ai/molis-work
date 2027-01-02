import { objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { file, filePage, searchDrive, upload, uploadFile } from "../microsoft-graph.js";
import { cursor, definite_failures, segment, str } from "../action-helpers.js";

const account = { service_id: "onedrive", methods: ["oauth", "token"] } as const;
const search = serviceAction("onedrive.file.search", {
  title: "Search OneDrive files", description: "Search files in the selected account's OneDrive.",
  title_text: { key: "onedrive.file.search" }, description_text: { key: "onedrive.file.search.description" },
  account: { ...account, scopes: ["Files.Read.All"] }, effect: "read", finds: true, result_items: { list: "items", id: "id", title: "name" },
  input: objectSchema({ query: str, cursor }, ["query"]), output: filePage,
}, ({ query }, call) => searchDrive(call, "me/drive", query));

const scopes = ["Files.ReadWrite"];
const put = upload("/v1.0/me/drive/root:/Upload.bin:/content");
const create = serviceAction("onedrive.file.upload", {
  title: "Upload a file to OneDrive", description: "Save the selected file as Upload.bin in the drive root. Graph assigns a new name on conflict.",
  title_text: { key: "onedrive.file.upload" }, description_text: { key: "onedrive.file.upload.description" },
  account: { ...account, scopes, send: put }, effect: "external_send",
  input: objectSchema({ file: uploadFile }), output: file,
}, async (_, { request }) => {
  const { data } = await request(put.path, { method: put.method, response: file });
  return { id: data.id, name: data.name, webUrl: data.webUrl };
});

const send = { method: "PATCH", path: "/v1.0/me/drive/items/{itemId}", definite_failures } as const;
const rename = serviceAction("onedrive.file.rename", {
  title: "Rename a OneDrive file", description: "Change the file name in its current OneDrive folder.",
  title_text: { key: "onedrive.file.rename" }, description_text: { key: "onedrive.file.rename.description" },
  account: { ...account, scopes, send }, effect: "external_send",
  input: objectSchema({ itemId: segment, name: str }), output: file,
}, async ({ itemId, name }, { request, refuse }) => {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }), response: file });
  if (data.id !== itemId) return refuse();
  return { id: data.id, name: data.name, webUrl: data.webUrl };
});

export default { actions: [search, create, rename], additional_scopes: scopes, scope_upgrade: "incremental" } satisfies ServiceActions;
