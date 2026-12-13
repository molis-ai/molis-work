import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const cursor = { type: ["string", "null"] } as const;
const segment = { ...str, pattern: "^(?!\\.{1,2}$)[^/]+$" } as const;
const id = { type: "integer", minimum: 1 } as const;
const repo = { workspace: segment, repository: segment };
const account = { service_id: "bitbucket", methods: ["oauth", "token"], scopes: ["pullrequest"] } as const;
const pull = objectSchema({ id, title: str, state: str });
const comment = objectSchema({ id, content: objectSchema({ raw: { type: "string" } }) });
const path = (workspace: string, repository: string) =>
  "/2.0/repositories/" + encodeURIComponent(workspace) + "/" + encodeURIComponent(repository) + "/pullrequests";

const list = serviceAction("bitbucket.pull.list", {
  title: "Bitbucket · List pull requests", description: "List open pull requests in a Bitbucket repository.",
  title_text: { key: "bitbucket.pull.list" }, description_text: { key: "bitbucket.pull.list.help" },
  account, effect: "read", input: objectSchema({ ...repo, cursor }, ["workspace", "repository"]),
  output: objectSchema({ items: arraySchema(pull), next_cursor: cursor }),
}, async ({ workspace, repository }, { request, cursor }) => {
  const page = Number(cursor.read() ?? "1");
  const { data } = await request(path(workspace, repository) + "?page=" + page, {
    response: objectSchema({ values: arraySchema(pull), next: str }, ["values"]),
  });
  return { items: data.values.map(({ id, title, state }) => ({ id, title, state })),
    next_cursor: data.next ? cursor.next(String(page + 1)) : null };
});

const read = serviceAction("bitbucket.pull.read", {
  title: "Bitbucket · Read a pull request", description: "Read a Bitbucket pull request with its description and comments.",
  title_text: { key: "bitbucket.pull.read" }, description_text: { key: "bitbucket.pull.read.help" },
  account, effect: "read", input: objectSchema({ ...repo, id, cursor }, ["workspace", "repository", "id"]),
  output: objectSchema({ ...pull.properties, description: { type: "string" }, comments: arraySchema(objectSchema({ id, body: { type: "string" } })), next_cursor: cursor }),
}, async ({ workspace, repository, id }, { request, cursor }) => {
  const url = path(workspace, repository) + "/" + id;
  const page = Number(cursor.read() ?? "1");
  const { data: { title, state, description } } = await request(url, {
    response: objectSchema({ ...pull.properties, description: { type: "string" } }),
  });
  const { data } = await request(url + "/activity?page=" + page, {
    response: objectSchema({ values: arraySchema(objectSchema({ comment }, [])), next: str }, ["values"]),
  });
  return { id, title, state, description, comments: data.values.flatMap(({ comment }) => comment ? [{ id: comment.id, body: comment.content.raw }] : []),
    next_cursor: data.next ? cursor.next(String(page + 1)) : null };
});

const send = { method: "POST", path: "/2.0/repositories/{workspace}/{repository}/pullrequests/{id}/comments",
  definite_failures: { "400": "invalid", "401": "reauth_required", "404": "not_found", "429": "rate_limited" } } as const;
const receipt = objectSchema({ id });
const post = serviceAction("bitbucket.pull.comment", {
  title: "Bitbucket · Comment on a pull request", description: "Post a comment on the specified Bitbucket pull request.",
  title_text: { key: "bitbucket.pull.comment" }, description_text: { key: "bitbucket.pull.comment.help" },
  account: { ...account, send }, effect: "external_send",
  input: objectSchema({ ...repo, id, content: { ...objectSchema({ raw: str }), additionalProperties: false } }), output: receipt,
}, async ({ content }, { request }) => {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify({ content }), response: receipt });
  return { id: data.id };
});

export default { actions: [list, read, post], additional_scopes: ["pullrequest"], scope_upgrade: "reconnect" } satisfies ServiceActions;
