import { objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { accessFailures, str } from "../action-helpers.js";

const scopes = ["w_member_social"];
// LinkedIn Posts returns the new post URN in a header with an empty 201 response.
const headers = { "LinkedIn-Version": "202608", "X-Restli-Protocol-Version": "2.0.0" };
// LinkedIn reads a post as its "little" text format, where these characters are markup and an unescaped one can cut the post off. A `#` in front
// of a word is a hashtag there too, as the person means it.
const send = { method: "POST", path: "/rest/posts", escape: { field: "commentary", prefix: "\\", characters: "\\|{}@[]()<>*_~", before_word: "#" },
  definite_failures: { ...accessFailures, 422: "invalid" } } as const;
const publish = serviceAction("linkedin.post.publish", {
  title: "Post on LinkedIn", description: "Publish a public text post as the selected LinkedIn member.",
  title_text: { key: "linkedin.post.publish" }, description_text: { key: "linkedin.post.publish.description" },
  account: { service_id: "linkedin", methods: ["oauth", "token"], scopes, send, headers,
    response: "empty", response_header: "x-restli-id" }, effect: "external_send",
  input: objectSchema({
    author: { ...str, pattern: "^urn:li:person:[A-Za-z0-9_-]+$" }, commentary: str,
    visibility: { type: "string", const: "PUBLIC" }, lifecycleState: { type: "string", const: "PUBLISHED" },
    distribution: { ...objectSchema({ feedDistribution: { type: "string", const: "MAIN_FEED" } }), additionalProperties: false },
  }), output: objectSchema({ id: str }),
}, async (input, { request, refuse }) => {
  const { header } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(input), response: { type: "null" } });
  if (!header) return refuse();
  return { id: header };
});

export default { actions: [publish], additional_scopes: scopes, scope_upgrade: "reconnect" } satisfies ServiceActions;
