import { ActionError, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const scopes = ["files.content.write"];
const send = { method: "POST", path: "/2/files/move_v2", definite_failures: {} } as const;
const file = objectSchema({ id: str, name: str, path_display: str });
const rename = serviceAction("dropbox.file.rename", {
  title: "Rename a Dropbox file", description: "Rename an item in the same Dropbox folder using its full old and new paths.",
  title_text: { key: "dropbox.file.rename" }, description_text: { key: "dropbox.file.rename.description" },
  account: { service_id: "dropbox", methods: ["oauth", "token"], scopes, send }, effect: "external_send",
  input: objectSchema({ from_path: str, to_path: str }), output: file,
}, async (input, { request }) => {
  // Dropbox move_v2 also accepts IDs and moves across folders. Only allow a change of name.
  const { from_path, to_path } = input;
  const parent = from_path.slice(0, from_path.lastIndexOf("/") + 1);
  if (!parent.startsWith("/") || parent !== to_path.slice(0, to_path.lastIndexOf("/") + 1) ||
      from_path.endsWith("/") || to_path.endsWith("/")) throw new ActionError("service.invalid", "Dropbox rename must stay in the same folder", { kind: "invalid", text_key: "common.service.invalid" });
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(input), response: objectSchema({ metadata: file }) });
  const { id, name, path_display } = data.metadata;
  return { id, name, path_display };
});

export default { actions: [rename], additional_scopes: scopes, scope_upgrade: "incremental" } satisfies ServiceActions;
