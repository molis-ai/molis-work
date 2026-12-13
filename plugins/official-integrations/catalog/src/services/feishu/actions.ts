import { objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const scopes = ["im:message:send_as_bot"];
const send = { method: "POST", path: "/open-apis/im/v1/messages", query: { receive_id_type: "chat_id" },
  definite_failures: { "99991672": "scope_required" } } as const;
const receipt = objectSchema({ message_id: str });
const message = serviceAction("feishu.message.send", {
  title: "Send a Feishu message", description: 'Send text to a Feishu chat. Set content to a JSON string such as {"text":"Hello"}.',
  title_text: { key: "feishu.message.send" }, description_text: { key: "feishu.message.send.help" },
  account: { service_id: "feishu", methods: ["token"], scopes, send }, effect: "external_send",
  input: objectSchema({ receive_id: str, msg_type: { type: "string", const: "text" }, content: str }), output: receipt,
}, async (input, { request, refuse }) => {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(input), response: objectSchema({ code: { type: "integer" }, data: receipt }, ["code"]) });
  if (data.code !== 0 || !data.data) return refuse(String(data.code));
  return { message_id: data.data.message_id };
});

export default { actions: [message], additional_scopes: scopes, scope_upgrade: "reconnect" } satisfies ServiceActions;
