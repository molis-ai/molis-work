import { objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { filePage, searchDrive } from "../microsoft-graph.js";

const str = { type: "string", minLength: 1 } as const;
const search = serviceAction("sharepoint.file.search", {
  title: "Search SharePoint files", description: "Search the default document library of a SharePoint site by site ID.",
  title_text: { key: "sharepoint.file.search" }, description_text: { key: "sharepoint.file.search.description" },
  account: { service_id: "sharepoint", methods: ["oauth", "token"], scopes: ["Sites.Read.All"] }, effect: "read",
  input: objectSchema({ siteId: str, query: str, cursor: { type: ["string", "null"] } }, ["siteId", "query"]), output: filePage,
}, async ({ siteId, query }, call) => {
  if (siteId === "." || siteId === "..") return call.refuse("invalid");
  return searchDrive(call, `sites/${encodeURIComponent(siteId)}/drive`, query);
});

export default { actions: [search] } satisfies ServiceActions;
