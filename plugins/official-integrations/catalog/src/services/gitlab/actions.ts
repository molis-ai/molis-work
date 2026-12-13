import { arraySchema, objectSchema, serviceAction, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const cursor = { type: ["string", "null"] } as const;
const segment = { ...str, pattern: "^(?!\\.{1,2}$)[^/]+$" } as const;
const id = { type: "integer", minimum: 1 } as const;
const account = { service_id: "gitlab", methods: ["oauth", "token"], scopes: ["read_api"] } as const;
const item = objectSchema({ id, iid: id, title: str, state: str, web_url: str });
const note = objectSchema({ id, body: { type: "string" }, author: objectSchema({ username: str }) });
const projectPath = (project: string) => "/api/v4/projects/" + encodeURIComponent(project);
const searchInput = objectSchema({ project: segment, query: str, cursor }, ["project", "query"]);
const searchOutput = objectSchema({ items: arraySchema(item), next_cursor: cursor });

async function find(project: string, kind: string, query: string, { request, cursor }: ServiceCall) {
  const page = Number(cursor.read() ?? "1");
  const params = new URLSearchParams({ search: query, scope: "all", page: String(page) });
  const { data, hasNext } = await request(projectPath(project) + "/" + kind + "?" + params, { response: arraySchema(item) });
  return { items: data.map(({ id, iid, title, state, web_url }) => ({ id, iid, title, state, web_url })),
    next_cursor: hasNext ? cursor.next(String(page + 1)) : null };
}

const issues = serviceAction("gitlab.issue.search", {
  title: "GitLab · Search issues", description: "Search issues by GitLab project ID and text.",
  title_text: { key: "gitlab.issue.search" }, description_text: { key: "gitlab.issue.search.help" },
  account, effect: "read", input: searchInput, output: searchOutput,
}, ({ project, query }, call) => find(project, "issues", query, call));

const merges = serviceAction("gitlab.merge.search", {
  title: "GitLab · Search merge requests", description: "Search merge requests by GitLab project ID and text.",
  title_text: { key: "gitlab.merge.search" }, description_text: { key: "gitlab.merge.search.help" },
  account, effect: "read", input: searchInput, output: searchOutput,
}, ({ project, query }, call) => find(project, "merge_requests", query, call));

const read = serviceAction("gitlab.issue.read", {
  title: "GitLab · Read an issue or merge request", description: "Read the description and notes by project ID and internal number.",
  title_text: { key: "gitlab.issue.read" }, description_text: { key: "gitlab.issue.read.help" },
  account, effect: "read",
  input: objectSchema({ project: segment, kind: { type: "string", enum: ["issues", "merge_requests"] }, iid: id, cursor }, ["project", "kind", "iid"]),
  output: objectSchema({ ...item.properties, description: cursor, comments: arraySchema(note), next_cursor: cursor }),
}, async ({ project, kind, iid }, { request, cursor }) => {
  const path = `${projectPath(project)}/${kind}/${iid}`;
  const page = Number(cursor.read() ?? "1");
  const { data } = await request(path, { response: item });
  const { data: notes, hasNext } = await request(path + "/notes?page=" + page, { response: arraySchema(note) });
  const { id, title, state, web_url } = data;
  const description = Reflect.get(data, "description");
  return { id, iid, title, state, web_url, description: typeof description === "string" ? description : null,
    comments: notes.map(({ id, body, author }) => ({ id, body, author: { username: author.username } })),
    next_cursor: hasNext ? cursor.next(String(page + 1)) : null };
});

const file = objectSchema({ file_path: str, content: { type: "string" }, encoding: { type: "string", const: "base64" }, blob_id: str });

const readFile = serviceAction("gitlab.file.read", {
  title: "GitLab · Read a repository file", description: "Read a GitLab file as Base64 at the specified ref.",
  title_text: { key: "gitlab.file.read" }, description_text: { key: "gitlab.file.read.help" },
  account, effect: "read", input: objectSchema({ project: segment, path: { ...str, pattern: "^(?![.]{1,2}$).+" }, ref: str }), output: file,
}, async ({ project, path, ref }, { request }) => {
  const url = projectPath(project) + "/repository/files/" + encodeURIComponent(path) + "?ref=" + encodeURIComponent(ref);
  const { data: { file_path, content, encoding, blob_id } } = await request(url, { response: file });
  return { file_path, content, encoding, blob_id };
});

const send = { method: "POST", path: "/api/graphql", definite_failures: { "401": "reauth_required", "429": "rate_limited" } } as const;
const receipt = objectSchema({ id: str });
const response = objectSchema({ data: objectSchema({ result: objectSchema({ record: receipt, errors: { ...arraySchema(str), maxItems: 0 } }) }) });

// Only the declared mutation and its variables may be submitted for review.
async function deliver(input: unknown, { request }: ServiceCall) {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(input), response });
  return { id: data.data.result.record.id };
}

const create = serviceAction("gitlab.issue.create", {
  title: "GitLab · Create an issue", description: "Create an issue in the specified GitLab project.",
  title_text: { key: "gitlab.issue.create" }, description_text: { key: "gitlab.issue.create.help" },
  account: { service_id: "gitlab", methods: ["oauth", "token"], scopes: ["api"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($projectPath:ID!,$title:String!,$description:String){result:createIssue(input:{projectPath:$projectPath,title:$title,description:$description}){errors record:issue{id}}}" },
    variables: { ...objectSchema({ projectPath: str, title: str, description: str }, ["projectPath", "title"]), additionalProperties: false },
  }), output: receipt,
}, deliver);

const postComment = serviceAction("gitlab.issue.comment", {
  title: "GitLab · Add a comment", description: "Comment on a GitLab issue or merge request by global ID.",
  title_text: { key: "gitlab.issue.comment" }, description_text: { key: "gitlab.issue.comment.help" },
  account: { service_id: "gitlab", methods: ["oauth", "token"], scopes: ["api"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($noteableId:NoteableID!,$body:String!){result:createNote(input:{noteableId:$noteableId,body:$body}){errors record:note{id}}}" },
    variables: { ...objectSchema({ noteableId: { ...str, pattern: "^gid://gitlab/(Issue|MergeRequest)/[0-9]+$" }, body: str }), additionalProperties: false },
  }), output: receipt,
}, deliver);

const issueState = serviceAction("gitlab.issue.state", {
  title: "GitLab · Close or reopen an issue", description: "Change the state of a GitLab issue by project path and internal number.",
  title_text: { key: "gitlab.issue.state" }, description_text: { key: "gitlab.issue.state.help" },
  account: { service_id: "gitlab", methods: ["oauth", "token"], scopes: ["api"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($projectPath:ID!,$iid:String!,$stateEvent:IssueStateEvent!){result:updateIssue(input:{projectPath:$projectPath,iid:$iid,stateEvent:$stateEvent}){errors record:issue{id}}}" },
    variables: { ...objectSchema({ projectPath: str, iid: str, stateEvent: { type: "string", enum: ["CLOSE", "REOPEN"] } }), additionalProperties: false },
  }), output: receipt,
}, deliver);

const mergeState = serviceAction("gitlab.merge.state", {
  title: "GitLab · Close or reopen a merge request", description: "Change the state of a GitLab merge request by project path and internal number.",
  title_text: { key: "gitlab.merge.state" }, description_text: { key: "gitlab.merge.state.help" },
  account: { service_id: "gitlab", methods: ["oauth", "token"], scopes: ["api"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($projectPath:ID!,$iid:String!,$state:MergeRequestNewState!){result:mergeRequestUpdate(input:{projectPath:$projectPath,iid:$iid,state:$state}){errors record:mergeRequest{id}}}" },
    variables: { ...objectSchema({ projectPath: str, iid: str, state: { type: "string", enum: ["CLOSED", "OPEN"] } }), additionalProperties: false },
  }), output: receipt,
}, deliver);

export default { actions: [issues, merges, read, readFile, create, postComment, issueState, mergeState], additional_scopes: ["api"], scope_upgrade: "reconnect" } satisfies ServiceActions;
