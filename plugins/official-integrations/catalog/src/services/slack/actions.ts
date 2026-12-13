import { ActionError, objectSchema, serviceAction, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const sent = objectSchema({ channel: str, ts: str });
const response = objectSchema({ ok: { type: "boolean" }, ...sent.properties, error: str }, ["ok"]);
const failures = new Map<string, Parameters<ServiceCall["refuse"]>[0]>([
  ["missing_scope", "scope_required"], ["channel_not_found", "not_found"], ["invalid_auth", "reauth_required"],
  ["token_revoked", "reauth_required"], ["token_expired", "reauth_required"], ["not_in_channel", "forbidden"], ["ratelimited", "rate_limited"],
]);
const send = { method: "POST", path: "/api/chat.postMessage" } as const;
const scopes = ["chat:write"];
const message = serviceAction("slack.message.send", {
  title: "Send a message", description: "Post a message or reply in a Slack conversation.",
  title_text: { key: "slack.message.send" }, description_text: { key: "slack.message.description" },
  account: { service_id: "slack", methods: ["oauth", "token"], scopes, send }, effect: "external_send",
  // Slack truncates messages above 40,000 characters.
  input: objectSchema({ channel: str, text: { ...str, maxLength: 40_000 }, thread_ts: str }, ["channel", "text"]), output: sent,
}, async (input, { request, refuse }) => {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" }, body: JSON.stringify(input), response });
  if (!data.ok && data.error) return refuse(failures.get(data.error) ?? "upstream");
  if (!data.ok || !data.channel || !data.ts) throw new ActionError("actions.outcome_unknown", "Missing Slack receipt", { text_key: "common.service.unknown" });
  return { channel: data.channel, ts: data.ts };
});

export default { actions: [message], additional_scopes: scopes, scope_upgrade: "incremental" } satisfies ServiceActions;
