import { arraySchema, objectSchema, serviceAction, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { cursor, requestFailures, segment, str } from "../action-helpers.js";

const account = { service_id: "vercel", methods: ["oauth", "token"] } as const;
const deployment = objectSchema({ uid: str, name: str, url: str, state: str });
const detail = objectSchema({ id: str, name: str, url: str, readyState: str });
const event = objectSchema({ created: { type: "number" }, type: str, text: { type: "string" }, payload: objectSchema({}) }, ["created", "type"]);

const list = serviceAction("vercel.deployment.list", {
  title: "Vercel · List deployments", description: "List a Vercel project's deployments by project ID.",
  title_text: { key: "vercel.deployment.list" }, description_text: { key: "vercel.deployment.list.help" },
  account, effect: "read", result_items: { list: "items", id: "uid", title: "url" }, input: objectSchema({ projectId: str, teamId: str, cursor }, ["projectId"]),
  output: objectSchema({ items: arraySchema(deployment), next_cursor: cursor }),
}, async ({ projectId, teamId }, { request, cursor }) => {
  const params = new URLSearchParams({ projectId });
  if (teamId) params.set("teamId", teamId);
  const until = cursor.read();
  if (until) params.set("until", until);
  const { data } = await request("/v7/deployments?" + params, {
    response: objectSchema({ deployments: arraySchema(deployment), pagination: objectSchema({}) }),
  });
  const next = Reflect.get(data.pagination, "next");
  return { items: data.deployments.map(({ uid, name, url, state }) => ({ uid, name, url, state })),
    next_cursor: typeof next === "number" ? cursor.next(String(next)) : null };
});

const read = serviceAction("vercel.deployment.read", {
  title: "Vercel · Read deployment and build logs", description: "Read a Vercel deployment and its build log events.",
  title_text: { key: "vercel.deployment.read" }, description_text: { key: "vercel.deployment.read.help" },
  account, effect: "read", input: objectSchema({ deploymentId: segment, teamId: str }, ["deploymentId"]),
  output: objectSchema({ ...detail.properties, logs: arraySchema(objectSchema({ created: { type: "number" }, type: str, text: cursor })) }),
}, async ({ deploymentId, teamId }, { request, refuse }) => {
  const path = "/deployments/" + encodeURIComponent(deploymentId);
  const params = new URLSearchParams();
  if (teamId) params.set("teamId", teamId);
  const { data: { id, name, url, readyState } } = await request("/v13" + path + "?" + params, { response: detail });
  if (deploymentId !== id && deploymentId !== url) return refuse("upstream");
  params.set("follow", "0");
  params.set("limit", "-1"); // Vercel returns all available build events.
  const { data } = await request("/v3" + path + "/events?" + params, { response: arraySchema(event) });
  const logs = data.map(({ created, type, text, payload }) => ({
    created, type, text: text ?? (isRecord(payload) && typeof payload.text === "string" ? payload.text : null),
  }));
  return { id, name, url, readyState, logs };
});

const send = { method: "POST", path: "/v13/deployments?teamId={teamId}",
  definite_failures: requestFailures } as const;

const redeploy = serviceAction("vercel.deployment.redeploy", {
  title: "Vercel · Redeploy", description: "Redeploy the specified Vercel deployment using its existing settings.",
  title_text: { key: "vercel.deployment.redeploy" }, description_text: { key: "vercel.deployment.redeploy.help" },
  account: { ...account, scopes: ["read-write:deployment"], send }, effect: "external_send",
  input: objectSchema({ name: str, deploymentId: str, teamId: segment }), output: detail,
}, async ({ teamId, ...input }, { request }) => {
  const { data: { id, name, url, readyState } } = await request(send.path, { method: send.method,
    headers: { "content-type": "application/json" }, body: JSON.stringify(input), response: detail });
  return { id, name, url, readyState };
});

export default { actions: [list, read, redeploy], additional_scopes: ["read-write:deployment"], scope_upgrade: "reconnect" } satisfies ServiceActions;
