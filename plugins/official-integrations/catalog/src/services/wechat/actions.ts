import { objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { str, stringSchema as text } from "../action-helpers.js";

const account = { service_id: "wechat", methods: ["token"] } as const;
const errcode = { type: "integer" } as const;
const member = objectSchema({ userid: str, name: text }, ["userid"]);
const read = serviceAction("wechat.member.read", {
  title: "Look up a WeCom member", description: "Look up a member by user ID within the WeCom application's visibility range.",
  title_text: { key: "wechat.member.read" }, description_text: { key: "wechat.member.read.help" },
  account, effect: "read", input: objectSchema({ userid: str }), output: member,
}, async ({ userid }, { request, refuse }) => {
  const { data } = await request(`/cgi-bin/user/get?${new URLSearchParams({ userid })}`,
    { response: objectSchema({ errcode, userid: str, name: text }, ["errcode"]) });
  if (data.errcode === 60111) return refuse("not_found");
  if (data.errcode === 40001 || data.errcode === 40014 || data.errcode === 41001 || data.errcode === 42001) return refuse("reauth_required");
  if (data.errcode === 45009) return refuse("rate_limited");
  if (data.errcode === 48002 || data.errcode === 60011) return refuse("scope_required");
  if (data.errcode !== 0 || data.userid !== userid) return refuse("upstream");
  return { userid: data.userid, ...(data.name !== undefined && { name: data.name }) };
});

const send = { method: "POST", path: "/cgi-bin/message/send", definite_failures: {
  401: "reauth_required", 403: "forbidden", 429: "rate_limited",
  40001: "reauth_required", 40014: "reauth_required", 41001: "reauth_required", 42001: "reauth_required",
  48002: "scope_required", 60011: "scope_required",
  40003: "invalid", 40056: "invalid", 81013: "invalid", 45009: "rate_limited",
} } as const;
const scopes = ["message:send"];
const receipt = { msgid: str, invaliduser: text, unlicenseduser: text };
const message = serviceAction("wechat.message.send", {
  title: "Send a WeCom app message", description: "Send text to WeCom users by ID. Check invaliduser and unlicenseduser for recipients who were skipped.",
  title_text: { key: "wechat.message.send" }, description_text: { key: "wechat.message.send.help" },
  account: { ...account, scopes, send }, effect: "external_send",
  input: objectSchema({ touser: str, agentid: { type: "integer", minimum: 1 }, msgtype: { type: "string", const: "text" },
    text: { ...objectSchema({ content: str }), additionalProperties: false } }),
  output: objectSchema(receipt, ["msgid"]),
}, async (input, { request, refuse }) => {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(input), response: objectSchema({ errcode, ...receipt }, ["errcode"]) });
  if (data.errcode !== 0 || !data.msgid) return refuse(String(data.errcode));
  const { msgid, invaliduser, unlicenseduser } = data;
  return { msgid, ...(invaliduser && { invaliduser }), ...(unlicenseduser && { unlicenseduser }) };
});

export default { actions: [read, message], additional_scopes: scopes, scope_upgrade: "reconnect" } satisfies ServiceActions;
