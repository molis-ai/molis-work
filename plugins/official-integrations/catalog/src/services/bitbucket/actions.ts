import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { cursor, definite_failures, positiveIntSchema as id, segment, str } from "../action-helpers.js";

const repo = { workspace: segment, repository: segment };
const account = { service_id: "bitbucket", methods: ["oauth", "token"], scopes: ["pullrequest"] } as const;
const pull = objectSchema({ id, title: str, state: str });
// A pull request's id counts within its repository. Only its page address tells it from another repository's.
const listed = objectSchema({ ...pull.properties, url: str });
const comment = objectSchema({ id, content: objectSchema({ raw: { type: "string" } }) });
const path = (workspace: string, repository: string) =>
  "/2.0/repositories/" + encodeURIComponent(workspace) + "/" + encodeURIComponent(repository) + "/pullrequests";

const list = serviceAction("bitbucket.pull.list", {
  title: "Bitbucket · List pull requests", description: "List open pull requests in a Bitbucket repository.",
  title_text: { key: "bitbucket.pull.list" }, description_text: { key: "bitbucket.pull.list.help" },
  account, effect: "read", result_items: { list: "items", id: "url", title: "title" }, input: objectSchema({ ...repo, cursor }, ["workspace", "repository"]),
  output: objectSchema({ items: arraySchema(listed), next_cursor: cursor }),
}, async ({ workspace, repository }, { request, cursor }) => {
  const page = Number(cursor.read() ?? "1");
  const { data } = await request(path(workspace, repository) + "?page=" + page, {
    response: objectSchema({ values: arraySchema(objectSchema({ ...pull.properties, links: objectSchema({ html: objectSchema({ href: str }) }) })), next: str }, ["values"]),
  });
  return { items: data.values.map(({ id, title, state, links }) => ({ id, title, state, url: links.html.href })),
    next_cursor: data.next ? cursor.next(String(page + 1)) : null };
});

const read = serviceAction("bitbucket.pull.read", {
  title: "Bitbucket · Read a pull request", description: "Read a Bitbucket pull request with its description and comments.",
  title_text: { key: "bitbucket.pull.read" }, description_text: { key: "bitbucket.pull.read.help" },
  account, effect: "read", input: objectSchema({ ...repo, id, cursor }, ["workspace", "repository", "id"]),
  output: objectSchema({ ...pull.properties, description: { type: "string" }, comments: arraySchema(objectSchema({ id, body: { type: "string" } })), next_cursor: cursor }),
}, async ({ workspace, repository, id }, { request, cursor, refuse }) => {
  const url = path(workspace, repository) + "/" + id;
  const position = cursor.read();
  const { data: { id: found, title, state, description } } = await request(url, {
    response: objectSchema({ ...pull.properties, description: { type: "string" } }),
  });
  if (found !== id) return refuse("upstream");
  // Bitbucket goes on through a pull request's activity by a mark of its own, and refuses a page number.
  const { data } = await request(url + "/activity" + (position ? "?" + new URLSearchParams({ ctx: position }) : ""), {
    response: objectSchema({ values: arraySchema(objectSchema({ comment }, [])), next: str }, ["values"]),
  });
  const next = data.next && URL.canParse(data.next) ? new URL(data.next).searchParams.get("ctx") : null;
  if (data.next && !next) return refuse("upstream");
  return { id, title, state, description, comments: data.values.flatMap(({ comment }) => comment ? [{ id: comment.id, body: comment.content.raw }] : []),
    next_cursor: next ? cursor.next(next) : null };
});

const send = { method: "POST", path: "/2.0/repositories/{workspace}/{repository}/pullrequests/{id}/comments",
  definite_failures } as const;
const receipt = objectSchema({ id });
const post = serviceAction("bitbucket.pull.comment", {
  title: "Bitbucket · Comment on a pull request", description: "Post a comment on the specified Bitbucket pull request.",
  title_text: { key: "bitbucket.pull.comment" }, description_text: { key: "bitbucket.pull.comment.help" },
  account: { ...account, scopes: ["pullrequest:write"], send }, effect: "external_send",
  input: objectSchema({ ...repo, id, content: { ...objectSchema({ raw: str }), additionalProperties: false } }), output: receipt,
}, async ({ content }, { request }) => {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify({ content }), response: receipt });
  return { id: data.id };
});

export default { actions: [list, read, post], additional_scopes: ["pullrequest", "pullrequest:write"], scope_upgrade: "reconnect" } satisfies ServiceActions;
