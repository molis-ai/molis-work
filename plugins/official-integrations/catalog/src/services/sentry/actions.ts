import { arraySchema, objectSchema, serviceAction, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { cursor, requestFailures, segment, str } from "../action-helpers.js";

const account = { service_id: "sentry", methods: ["oauth", "token"], scopes: ["event:read"] } as const;
const issue = objectSchema({ id: str, title: str, status: str, permalink: str });
const path = (organization: string) => "/api/0/organizations/" + encodeURIComponent(organization) + "/issues/";
const frame = objectSchema({ filename: cursor, function: cursor, lineNo: { type: ["integer", "null"] } });
const event = objectSchema({ eventID: str, entries: arraySchema(objectSchema({ type: str, data: objectSchema({}) })) });

const search = serviceAction("sentry.issue.search", {
  title: "Sentry · Search issues", description: "Search Sentry issues in an organization.",
  title_text: { key: "sentry.issue.search" }, description_text: { key: "sentry.issue.search.help" },
  account: { ...account, cursor: { link: "cursor" } }, effect: "read", finds: true, result_items: { list: "items", id: "id", title: "title" },
  input: objectSchema({ organization: segment, query: str, cursor }, ["organization", "query"]),
  output: objectSchema({ items: arraySchema(issue), next_cursor: cursor }),
}, async ({ organization, query }, { request, cursor }) => {
  const params = new URLSearchParams({ query });
  const after = cursor.read();
  if (after) params.set("cursor", after);
  const { data, nextCursor } = await request(path(organization) + "?" + params, { response: arraySchema(issue) });
  // Sentry supplies a next link even on an empty page.
  return { items: data.map(({ id, title, status, permalink }) => ({ id, title, status, permalink })),
    next_cursor: data.length && nextCursor ? cursor.next(nextCursor) : null };
});

const read = serviceAction("sentry.issue.read", {
  title: "Sentry · Read an issue and stack traces", description: "Read a Sentry issue and stack frames from its latest event.",
  title_text: { key: "sentry.issue.read" }, description_text: { key: "sentry.issue.read.help" },
  account, effect: "read", input: objectSchema({ organization: segment, issue: segment }),
  output: objectSchema({ ...issue.properties, eventID: str, stacks: arraySchema(arraySchema(frame)) }),
}, async ({ organization, issue: issueId }, { request, refuse }) => {
  const url = path(organization) + encodeURIComponent(issueId) + "/";
  const { data: report } = await request(url, { response: issue });
  const { id, title, status, permalink } = report;
  if (id !== issueId && Reflect.get(report, "shortId") !== issueId) return refuse("upstream");
  const { data: { eventID, entries } } = await request(url + "events/latest/", { response: event });
  const stacks = entries.flatMap(({ type, data }) => {
    if (!isRecord(data)) return [];
    const traces = type === "exception" && Array.isArray(data.values)
      ? data.values.filter(isRecord).map(value => value.stacktrace) : type === "stacktrace" ? [data] : [];
    return traces.filter(isRecord).flatMap(trace => Array.isArray(trace.frames) ? [trace.frames.filter(isRecord).map(frame => ({
      filename: frame.filename ?? null, function: frame.function ?? null, lineNo: frame.lineNo ?? null,
    }))] : []);
  });
  return { id, title, status, permalink, eventID, stacks };
});

const send = { method: "PUT", path: "/api/0/organizations/{organization}/issues/{issue}/",
  definite_failures: requestFailures } as const;
const receipt = objectSchema({ id: str, status: str });
const update = serviceAction("sentry.issue.status", {
  title: "Sentry · Change issue status", description: "Resolve, ignore or reopen a Sentry issue.",
  title_text: { key: "sentry.issue.status" }, description_text: { key: "sentry.issue.status.help" },
  account: { ...account, scopes: ["event:write"], send }, effect: "external_send",
  input: objectSchema({ organization: segment, issue: segment, status: { type: "string", enum: ["resolved", "ignored", "unresolved"] } }),
  output: receipt,
}, async ({ issue, status }, { request, refuse }) => {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify({ status }), response: receipt });
  if ((data.id !== issue && Reflect.get(data, "shortId") !== issue) || data.status !== status) return refuse();
  return { id: data.id, status: data.status };
});

export default { actions: [search, read, update], additional_scopes: ["event:write"], scope_upgrade: "reconnect" } satisfies ServiceActions;
