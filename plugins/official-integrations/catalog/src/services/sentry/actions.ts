import { arraySchema, objectSchema, serviceAction, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const cursor = { type: ["string", "null"] } as const;
const segment = { ...str, pattern: "^(?!\\.{1,2}$)[^/]+$" } as const;
const account = { service_id: "sentry", methods: ["oauth", "token"], scopes: ["event:read"] } as const;
const issue = objectSchema({ id: str, title: str, status: str, permalink: str });
const path = (organization: string) => "/api/0/organizations/" + encodeURIComponent(organization) + "/issues/";
const frame = objectSchema({ filename: cursor, function: cursor, lineNo: { type: ["integer", "null"] } });
const event = objectSchema({ eventID: str, entries: arraySchema(objectSchema({ type: str, data: objectSchema({}) })) });

const search = serviceAction("sentry.issue.search", {
  title: "Sentry · Search issues", description: "Search the first page of Sentry issues in an organization.",
  title_text: { key: "sentry.issue.search" }, description_text: { key: "sentry.issue.search.help" },
  account, effect: "read", input: objectSchema({ organization: segment, query: str }),
  output: objectSchema({ items: arraySchema(issue), first_page_only: { type: "boolean" } }),
}, async ({ organization, query }, { request }) => {
  // Sentry supplies the opaque continuation only in Link, including a next link on the last page.
  const { data } = await request(path(organization) + "?query=" + encodeURIComponent(query), { response: arraySchema(issue) });
  return { items: data.map(({ id, title, status, permalink }) => ({ id, title, status, permalink })), first_page_only: true };
});

const read = serviceAction("sentry.issue.read", {
  title: "Sentry · Read an issue and stack traces", description: "Read a Sentry issue and stack frames from its latest event.",
  title_text: { key: "sentry.issue.read" }, description_text: { key: "sentry.issue.read.help" },
  account, effect: "read", input: objectSchema({ organization: segment, issue: segment }),
  output: objectSchema({ ...issue.properties, eventID: str, stacks: arraySchema(arraySchema(frame)) }),
}, async ({ organization, issue: issueId }, { request }) => {
  const url = path(organization) + encodeURIComponent(issueId) + "/";
  const { data: { id, title, status, permalink } } = await request(url, { response: issue });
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

export default { actions: [search, read] } satisfies ServiceActions;
