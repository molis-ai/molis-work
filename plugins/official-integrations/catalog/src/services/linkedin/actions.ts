import { objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const scopes = ["w_member_social"];
// LinkedIn Posts returns the new post URN in a header with an empty 201 response.
const headers = { "LinkedIn-Version": "202608", "X-Restli-Protocol-Version": "2.0.0" };
const send = { method: "POST", path: "/rest/posts",
  definite_failures: { "400": "invalid", "401": "reauth_required", "403": "forbidden", "422": "invalid", "429": "rate_limited" } } as const;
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
