import { objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { filePage, searchDrive } from "../microsoft-graph.js";

const search = serviceAction("onedrive.file.search", {
  title: "Search OneDrive files", description: "Search files in the selected account's OneDrive.",
  title_text: { key: "onedrive.file.search" }, description_text: { key: "onedrive.file.search.description" },
  account: { service_id: "onedrive", methods: ["oauth", "token"], scopes: ["Files.Read.All"] }, effect: "read",
  input: objectSchema({ query: { type: "string", minLength: 1 }, cursor: { type: ["string", "null"] } }, ["query"]), output: filePage,
}, ({ query }, call) => searchDrive(call, "me/drive", query));

export default { actions: [search] } satisfies ServiceActions;
