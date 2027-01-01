import { arraySchema, isRecord, nullableSchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import { cursor, nonNegativeIntSchema as count, segment, str, stringSchema as text } from "../action-helpers.js";

/**
 * Reading one repository's pull requests: the list, one pull request, one file's patch, what people said, and one check. GitHub's own
 * words for a state are kept in lower case; what a state means for the person is the reader's to decide.
 */
export const flag = { type: "boolean" } as const;
const optional = nullableSchema(str);
const repo = { owner: segment, repository: segment };
const which = { ...repo, number: { type: "integer", minimum: 1 } } as const;
const graphql = (query: string, parameters: readonly string[]) => ({ service_id: "github", methods: ["oauth", "token"], post: { path: "/graphql", parameters, graphql: query } }) as const;

type Json = Readonly<Record<string, unknown>>;
/** A nested value of an answer, or undefined. GitHub leaves out what the account may not read, so every step may be missing. */
const at = (value: unknown, ...path: readonly string[]): unknown => path.reduce<unknown>((now, key) => isRecord(now) ? now[key] : undefined, value);
const rows = (value: unknown, ...path: readonly string[]): readonly Json[] => { const found = at(value, ...path, "nodes"); return Array.isArray(found) ? found.filter(isRecord) : []; };
// An absent list or a null node cannot tell the sender that a previous attempt did not arrive.
function hasRows(value: unknown, ...path: readonly string[]): boolean {
  const nodes = at(value, ...path, "nodes");
  return Array.isArray(nodes) && nodes.every(isRecord);
}
const said = (value: unknown, ...path: readonly string[]): string | null => { const found = at(value, ...path); return typeof found === "string" && found !== "" ? found : null; };
const number = (value: unknown, ...path: readonly string[]): number => { const found = at(value, ...path); return typeof found === "number" ? found : 0; };
const yes = (value: unknown, ...path: readonly string[]): boolean => at(value, ...path) === true;
const lower = (value: unknown, ...path: readonly string[]): string => (said(value, ...path) ?? "unknown").toLowerCase();

/** GraphQL answers 200 with `errors` beside whatever could be read, or alone when nothing was. */
const answer = objectSchema({ data: nullableSchema(objectSchema({})), errors: arraySchema(objectSchema({})) }, []);
const problems = (reply: unknown): readonly Json[] => { const found = at(reply, "errors"); return Array.isArray(found) ? found.filter(isRecord) : []; };
const refusal = (reply: unknown): "not_found" | "forbidden" | "rate_limited" | "upstream" => {
  const kinds = problems(reply).map(problem => said(problem, "type"));
  return kinds.includes("RATE_LIMITED") ? "rate_limited" : kinds.includes("NOT_FOUND") ? "not_found" : kinds.some(kind => kind === "FORBIDDEN" || kind === "INSUFFICIENT_SCOPES") ? "forbidden" : "upstream";
};
const unreadable = (reply: unknown, field: string) => problems(reply).some(problem => { const path = problem.path; return Array.isArray(path) && path.includes(field); });

const FAILED = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure", "stale", "error"]);
const PASSED = new Set(["success", "neutral"]);
type CheckState = "passed" | "failed" | "running" | "skipped";
const checkState = (state: string): CheckState => FAILED.has(state) ? "failed" : PASSED.has(state) ? "passed" : state === "skipped" ? "skipped" : "running";

const checkCounts = objectSchema({ total: count, passed: count, failed: count, running: count, skipped: count });
const summary = {
  id: str, number: count, title: text, url: str, state: str, draft: flag, updated_at: str, merged_at: optional, author: optional, mine: flag,
  head: str, head_sha: str, base: str, from_fork: flag, mergeable: str, merge_state: str, review: str, review_requested: flag, reviewed_sha: optional,
  open_threads: count, checks: nullableSchema(checkCounts), checks_unreadable: flag,
} as const;

const SUMMARY = `id number title url isDraft state updatedAt mergedAt viewerDidAuthor author{login} headRefName headRefOid baseRefName isCrossRepository
 mergeable mergeStateStatus reviewDecision viewerLatestReviewRequest{id} viewerLatestReview{commit{oid}} reviewThreads(first:100){nodes{isResolved}}`;
const COUNTS = "checkRunCountsByState{count state} statusContextCountsByState{count state}";

function counted(contexts: unknown) {
  const counts = { total: 0, passed: 0, failed: 0, running: 0, skipped: 0 };
  for (const kind of ["checkRunCountsByState", "statusContextCountsByState"]) {
    const found = at(contexts, kind);
    for (const row of Array.isArray(found) ? found.filter(isRecord) : []) {
      const many = number(row, "count");
      counts.total += many;
      counts[checkState(lower(row, "state"))] += many;
    }
  }
  return counts;
}

/** `contexts` is the head commit's rolled-up checks; null when the commit has none. */
const summarized = (pull: Json, contexts: unknown, hidden: boolean) => ({
  id: said(pull, "id") ?? "", number: number(pull, "number"), title: said(pull, "title") ?? "", url: said(pull, "url") ?? "", state: lower(pull, "state"), draft: yes(pull, "isDraft"),
  updated_at: said(pull, "updatedAt") ?? "", merged_at: said(pull, "mergedAt"), author: said(pull, "author", "login"), mine: yes(pull, "viewerDidAuthor"),
  head: said(pull, "headRefName") ?? "", head_sha: said(pull, "headRefOid") ?? "", base: said(pull, "baseRefName") ?? "", from_fork: yes(pull, "isCrossRepository"),
  mergeable: lower(pull, "mergeable"), merge_state: lower(pull, "mergeStateStatus"), review: said(pull, "reviewDecision")?.toLowerCase() ?? "none",
  review_requested: isRecord(at(pull, "viewerLatestReviewRequest")), reviewed_sha: said(pull, "viewerLatestReview", "commit", "oid"),
  open_threads: rows(pull, "reviewThreads").filter(thread => !yes(thread, "isResolved")).length, checks: isRecord(contexts) ? counted(contexts) : null, checks_unreadable: hidden,
});

const LIST = `query PullList($owner:String!,$repository:String!){viewer{login} repository(owner:$owner,name:$repository){
 open:pullRequests(states:OPEN,first:50,orderBy:{field:UPDATED_AT,direction:DESC}){totalCount nodes{...Pull}}
 merged:pullRequests(states:MERGED,first:5,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{...Pull}}}}
fragment Pull on PullRequest{${SUMMARY} commits(last:1){nodes{commit{statusCheckRollup{contexts(first:1){${COUNTS}}}}}}}`;

export const pullList = serviceAction("github.pull.list", {
  title: "GitHub · List pull requests", description: "List a repository's open pull requests, and the ones merged last, with their checks and review state.",
  title_text: { key: "github.pull.list" }, description_text: { key: "github.pull.list.help" },
  account: graphql(LIST, ["owner", "repository"]), effect: "read", result_items: { list: "open", id: "id", title: "title" },
  input: objectSchema(repo), output: objectSchema({ viewer: str, open: arraySchema(objectSchema(summary)), open_total: count, more: flag, merged: arraySchema(objectSchema(summary)) }),
}, async (variables, { request, refuse }) => {
  const { data } = await request("/graphql", { parameters: variables, response: answer });
  const repository = at(data, "data", "repository"), viewer = said(data, "data", "viewer", "login");
  if (!isRecord(repository) || !viewer || !hasRows(repository, "open") || !hasRows(repository, "merged")) return refuse(refusal(data));
  const hidden = unreadable(data, "statusCheckRollup");
  const each = (name: string) => rows(repository, name).map(pull => summarized(pull, at(rows(pull, "commits")[0], "commit", "statusCheckRollup", "contexts"), hidden));
  const open = each("open"), open_total = number(repository, "open", "totalCount");
  if (typeof at(repository, "open", "totalCount") !== "number" || open_total < open.length) return refuse("upstream");
  return { viewer, open, open_total, more: open_total > open.length, merged: each("merged") };
});

const checkRow = objectSchema({ id: str, kind: { type: "string", enum: ["run", "status"] }, name: str, state: { type: "string", enum: ["passed", "failed", "running", "skipped"] }, required: flag, seconds: nullableSchema(count), url: optional, note: optional,
  /** The GitHub Actions job this check is, which can be run again; null for a check another service made. */
  job_id: nullableSchema(count) });
const detail = {
  ...summary, viewer: str, body: text, head_repository: optional, labels: arraySchema(str),
  /** The ways this repository lets a pull request be merged, the account's usual one first. */
  merge_methods: arraySchema({ type: "string", enum: ["merge", "squash", "rebase"] }),
  additions: count, deletions: count,
  files_total: count, files: arraySchema(objectSchema({ path: str, change: str, additions: count, deletions: count })),
  reviewers: arraySchema(objectSchema({ name: str, state: str, current: flag })),
  commits_total: count, commits: arraySchema(objectSchema({ sha: str, title: text, at: str, signature: { type: "string", enum: ["verified", "unverified", "none"] } })),
  check_rows: arraySchema(checkRow), checks_total: count,
  deployments: arraySchema(objectSchema({ environment: str, state: str, url: optional, sha: str })),
} as const;

const READ = `query PullRead($owner:String!,$repository:String!,$number:Int!){viewer{login} repository(owner:$owner,name:$repository){pullRequest(number:$number){${SUMMARY}
 body labels(first:100){nodes{name}} headRepository{nameWithOwner} baseRepository{viewerDefaultMergeMethod mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed} additions deletions changedFiles files(first:100){nodes{path additions deletions changeType}}
 reviewRequests(first:20){nodes{requestedReviewer{__typename ...on User{login} ...on Bot{login} ...on Mannequin{login} ...on Team{name}}}}
 latestReviews(first:20){nodes{state author{login} commit{oid}}}
 commits(last:50){totalCount nodes{commit{oid messageHeadline committedDate signature{isValid} deployments(last:5){nodes{environment latestStatus{state environmentUrl}}}}}}
 head:commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){totalCount ${COUNTS} nodes{__typename
  ...on CheckRun{id databaseId checkSuite{app{slug}} name status conclusion startedAt completedAt detailsUrl title isRequired(pullRequestNumber:$number)}
  ...on StatusContext{id context state description targetUrl isRequired(pullRequestNumber:$number)}}}}}}}}}}`;

const seconds = (from: string | null, to: string | null): number | null => { const spent = from && to ? (Date.parse(to) - Date.parse(from)) / 1000 : NaN; return spent >= 0 ? Math.round(spent) : null; };

function checkRows(contexts: unknown) {
  return rows(contexts).map(row => {
    const run = said(row, "__typename") === "CheckRun";
    const state = run ? (lower(row, "status") === "completed" ? lower(row, "conclusion") : "running") : lower(row, "state");
    return { id: said(row, "id") ?? "", kind: run ? "run" as const : "status" as const, name: said(row, run ? "name" : "context") ?? "?", state: checkState(state), required: yes(row, "isRequired"),
      seconds: run ? seconds(said(row, "startedAt"), said(row, "completedAt")) : null, url: said(row, run ? "detailsUrl" : "targetUrl"), note: said(row, run ? "title" : "description"),
      job_id: run && said(row, "checkSuite", "app", "slug") === "github-actions" ? number(row, "databaseId") || null : null };
  });
}

const METHODS = [["merge", "mergeCommitAllowed"], ["squash", "squashMergeAllowed"], ["rebase", "rebaseMergeAllowed"]] as const;
function mergeMethods(pull: Json) {
  const usual = lower(pull, "baseRepository", "viewerDefaultMergeMethod"), allowed = METHODS.filter(([, field]) => yes(pull, "baseRepository", field)).map(([method]) => method);
  return allowed.sort((one, other) => Number(other === usual) - Number(one === usual));
}

/** Where each environment stands: the newest commit of this pull request that was sent there. */
function deployed(commits: readonly Json[]) {
  const found = new Map<string, { environment: string; state: string; url: string | null; sha: string }>();
  for (const row of [...commits].reverse()) for (const one of [...rows(row, "commit", "deployments")].reverse()) {
    const environment = said(one, "environment"), sha = said(row, "commit", "oid");
    if (environment && sha && !found.has(environment)) found.set(environment, { environment, sha, state: said(one, "latestStatus", "state")?.toLowerCase() ?? "pending", url: said(one, "latestStatus", "environmentUrl") });
  }
  return [...found.values()];
}

export const pullRead = serviceAction("github.pull.read", {
  title: "GitHub · Read a pull request", description: "Read one pull request: its description, changed files, commits and signatures, checks, reviewers, deployments and whether it can merge.",
  title_text: { key: "github.pull.read" }, description_text: { key: "github.pull.read.help" },
  account: graphql(READ, ["owner", "repository", "number"]), effect: "read", input: objectSchema(which), output: objectSchema(detail),
}, async (variables, { request, refuse }) => {
  const { data } = await request("/graphql", { parameters: variables, response: answer });
  const pull = at(data, "data", "repository", "pullRequest"), viewer = said(data, "data", "viewer", "login");
  if (!isRecord(pull) || !viewer) return refuse(refusal(data));
  if (pull.number !== variables.number) return refuse("upstream");
  const head_sha = said(pull, "headRefOid"), contexts = at(rows(pull, "head")[0], "commit", "statusCheckRollup", "contexts"), commits = rows(pull, "commits");
  const answered = rows(pull, "latestReviews").flatMap(review => { const name = said(review, "author", "login"); return name ? [{ name, state: lower(review, "state"), current: said(review, "commit", "oid") === head_sha }] : []; });
  // Asked again after an answer means the answer no longer counts.
  const asked = rows(pull, "reviewRequests").flatMap(row => { const name = said(row, "requestedReviewer", "login") ?? said(row, "requestedReviewer", "name"); return name ? [{ name, state: "requested", current: true }] : []; });
  return { ...summarized(pull, contexts, unreadable(data, "statusCheckRollup")), viewer, body: said(pull, "body") ?? "", head_repository: said(pull, "headRepository", "nameWithOwner"), merge_methods: mergeMethods(pull),
    additions: number(pull, "additions"), deletions: number(pull, "deletions"), files_total: number(pull, "changedFiles"),
    files: rows(pull, "files").map(file => ({ path: said(file, "path") ?? "?", change: lower(file, "changeType"), additions: number(file, "additions"), deletions: number(file, "deletions") })),
    labels: rows(pull, "labels").flatMap(label => said(label, "name") ?? []),
    reviewers: [...asked, ...answered.filter(one => !asked.some(row => row.name === one.name))],
    commits_total: number(pull, "commits", "totalCount"),
    commits: commits.map(row => ({ sha: said(row, "commit", "oid") ?? "?", title: said(row, "commit", "messageHeadline") ?? "", at: said(row, "commit", "committedDate") ?? "?",
      signature: !isRecord(at(row, "commit", "signature")) ? "none" as const : yes(row, "commit", "signature", "isValid") ? "verified" as const : "unverified" as const })),
    check_rows: checkRows(contexts), checks_total: number(contexts, "totalCount"), deployments: deployed(commits) };
});

const patched = objectSchema({ filename: str, status: str, additions: count, deletions: count, patch: text, previous_filename: str }, ["filename", "status", "additions", "deletions"]);

export const pullFile = serviceAction("github.pull.file", {
  title: "GitHub · Read a changed file", description: "Read the patch of one changed file of a pull request, named by its path and its position in the list `github.pull.read` gave.",
  title_text: { key: "github.pull.file" }, description_text: { key: "github.pull.file.help" },
  account: { service_id: "github", methods: ["oauth", "token"] }, effect: "read",
  input: objectSchema({ ...which, path: str, position: { type: "integer", minimum: 1, maximum: 3000 } }),
  output: objectSchema({ path: str, change: str, additions: count, deletions: count, patch: nullableSchema(text), previous_path: optional }),
}, async ({ owner, repository, number: pull, path, position }, { request, refuse }) => {
  // One file a page: a page of many can pass the size a reply may have.
  const { data } = await request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/pulls/${pull}/files?per_page=1&page=${position}`,
    { headers: { accept: "application/vnd.github+json" }, response: arraySchema(patched) });
  const file = data[0];
  if (!file || file.filename !== path) return refuse("not_found");
  // GitHub leaves the patch out for a binary file and for one that is too large.
  return { path, change: file.status, additions: file.additions, deletions: file.deletions, patch: said(file, "patch"), previous_path: said(file, "previous_filename") };
});

const message = {
  id: str, body: text, url: optional, at: str, author: optional, bot: flag, mine: flag, association: str, edited_at: optional, edited_by: optional, hidden: flag,
  /** In a review its author has not sent yet: GitHub gives it to them alone. */
  draft: flag,
} as const;
const thread = objectSchema({ id: str,
  /** The number of its first comment, which a reply names. */
  comment_id: nullableSchema(count), path: str, line: nullableSchema(count),
  /** Where it stood at the commit it was written on: `line` follows the change as it moves. */
  original_line: nullableSchema(count), start_line: nullableSchema(count), side: { type: "string", enum: ["before", "after"] }, resolved: flag, outdated: flag,
  can_reply: flag, can_resolve: flag, hunk: text, comments: arraySchema(objectSchema(message)), comments_total: count });

const TALK = `query PullTalk($owner:String!,$repository:String!,$number:Int!,$threads:Boolean!,$threadsAfter:String,$comments:Boolean!,$commentsAfter:String){repository(owner:$owner,name:$repository){pullRequest(number:$number){id headRefOid
 reviewThreads(first:30,after:$threadsAfter)@include(if:$threads){pageInfo{hasNextPage endCursor} nodes{id isResolved isOutdated path line originalLine startLine diffSide viewerCanReply viewerCanResolve comments(first:50){totalCount nodes{...Said diffHunk databaseId}}}}
 comments(first:50,after:$commentsAfter)@include(if:$comments){pageInfo{hasNextPage endCursor} nodes{...Said}}
 reviews(last:50)@include(if:$comments){totalCount nodes{id state body submittedAt url author{login __typename} authorAssociation viewerDidAuthor lastEditedAt editor{login} isMinimized}}}}}
fragment Said on Comment{id body createdAt lastEditedAt viewerDidAuthor author{login __typename} authorAssociation editor{login} ...on PullRequestReviewComment{url isMinimized state} ...on IssueComment{url isMinimized}}`;

const messaged = (row: Json) => ({
  id: said(row, "id") ?? "?", body: said(row, "body") ?? "", url: said(row, "url"), at: said(row, "createdAt") ?? said(row, "submittedAt") ?? "?", author: said(row, "author", "login"),
  bot: said(row, "author", "__typename") === "Bot", mine: yes(row, "viewerDidAuthor"), association: lower(row, "authorAssociation"),
  edited_at: said(row, "lastEditedAt"), edited_by: said(row, "editor", "login"), hidden: yes(row, "isMinimized"), draft: said(row, "state") === "PENDING",
});

/** Where both lists stand, as one page position: null once a list has been read to its end. */
type Places = { readonly threads: string | null; readonly comments: string | null };
function places(position: string | null): Places | undefined {
  if (position === null) return undefined;
  const found: unknown = JSON.parse(position);
  return { threads: said(found, "threads"), comments: said(found, "comments") };
}

export const pullDiscussion = serviceAction("github.pull.discussion", {
  title: "GitHub · Read a pull request's discussion", description: "Read what people wrote on a pull request: threads on code lines, conversation comments, and reviews with their verdict.",
  title_text: { key: "github.pull.discussion" }, description_text: { key: "github.pull.discussion.help" },
  account: { ...graphql(TALK, ["owner", "repository", "number", "threads", "threadsAfter", "comments", "commentsAfter"]), response_header: "date" }, effect: "read",
  input: objectSchema({ ...which, cursor }, ["owner", "repository", "number"]),
  output: objectSchema({ id: str, head_sha: str,
    /** When this was read by GitHub's own clock, as every `at` in it. */
    read_at: optional, threads: arraySchema(thread), comments: arraySchema(objectSchema(message)), reviews: arraySchema(objectSchema({ ...message, verdict: str })), reviews_total: count, next_cursor: cursor }),
}, async ({ owner, repository, number: pullNumber }, { request, cursor: page, refuse }) => {
  const from = places(page.read());
  const { data, header } = await request("/graphql", { response: answer, parameters: { owner, repository, number: pullNumber,
    threads: !from || from.threads !== null, ...(from?.threads ? { threadsAfter: from.threads } : {}), comments: !from || from.comments !== null, ...(from?.comments ? { commentsAfter: from.comments } : {}) } });
  const pull = at(data, "data", "repository", "pullRequest"), id = said(pull, "id"), head_sha = said(pull, "headRefOid");
  if (!id || !head_sha || problems(data).length) return refuse(refusal(data));
  const readable = (list: string) => hasRows(pull, list) && typeof at(pull, list, "pageInfo", "hasNextPage") === "boolean";
  if ((!from || from.threads !== null) && (!readable("reviewThreads") || rows(pull, "reviewThreads").some(thread => !hasRows(thread, "comments")))) return refuse("upstream");
  if ((!from || from.comments !== null) && (!readable("comments") || !hasRows(pull, "reviews"))) return refuse("upstream");
  const read_at = new Date(header ?? "");
  const rest = (list: string) => { if (!yes(pull, list, "pageInfo", "hasNextPage")) return null; return said(pull, list, "pageInfo", "endCursor") ?? refuse("upstream"); };
  const next: Places = { threads: rest("reviewThreads"), comments: rest("comments") };
  return { id, head_sha, read_at: Number.isNaN(read_at.getTime()) ? null : read_at.toISOString(),
    threads: rows(pull, "reviewThreads").map(row => {
      const comments = rows(row, "comments"), original = number(row, "originalLine"), line = number(row, "line") || original, start = number(row, "startLine");
      return { id: said(row, "id") ?? "?", comment_id: number(comments[0], "databaseId") || null, path: said(row, "path") ?? "?", line: line || null, original_line: original || null, start_line: start || null, side: said(row, "diffSide") === "LEFT" ? "before" as const : "after" as const,
        resolved: yes(row, "isResolved"), outdated: yes(row, "isOutdated"), can_reply: yes(row, "viewerCanReply"), can_resolve: yes(row, "viewerCanResolve"), hunk: said(comments[0], "diffHunk") ?? "",
        comments: comments.map(messaged), comments_total: number(row, "comments", "totalCount") };
    }),
    comments: rows(pull, "comments").map(messaged), reviews: from ? [] : rows(pull, "reviews").map(row => ({ ...messaged(row), verdict: lower(row, "state") })), reviews_total: number(pull, "reviews", "totalCount"),
    next_cursor: next.threads || next.comments ? page.next(JSON.stringify(next)) : null };
});

const CHECK = `query CheckRead($id:ID!){node(id:$id){...on CheckRun{id name status conclusion title summary text detailsUrl
 steps(first:100){nodes{name conclusion}} annotations(first:50){totalCount nodes{path message title annotationLevel location{start{line}}}}}}}`;

export const checkRead = serviceAction("github.check.read", {
  title: "GitHub · Read a check", description: "Read why a check ended as it did: its summary, the steps that failed and the places in the code it points at. The full log stays on GitHub.",
  title_text: { key: "github.check.read" }, description_text: { key: "github.check.read.help" },
  account: graphql(CHECK, ["id"]), effect: "read", input: objectSchema({ id: str }),
  output: objectSchema({ id: str, name: str, state: { type: "string", enum: ["passed", "failed", "running", "skipped"] }, title: optional, summary: optional, text: optional, url: optional, failed_steps: arraySchema(str),
    places: arraySchema(objectSchema({ path: optional, line: nullableSchema(count), level: str, title: optional, message: text })), places_total: count }),
}, async ({ id }, { request, refuse }) => {
  const { data } = await request("/graphql", { parameters: { id }, response: answer });
  const check = at(data, "data", "node"), name = said(check, "name");
  if (!isRecord(check) || !name) return refuse(problems(data).length ? refusal(data) : "not_found");
  if (check.id !== id) return refuse("upstream");
  return { id, name, state: checkState(lower(check, "status") === "completed" ? lower(check, "conclusion") : "running"), title: said(check, "title"), summary: said(check, "summary"), text: said(check, "text"),
    url: said(check, "detailsUrl"), failed_steps: rows(check, "steps").filter(step => checkState(lower(step, "conclusion")) === "failed").flatMap(step => said(step, "name") ?? []),
    places: rows(check, "annotations").map(one => ({ path: said(one, "path"), line: number(one, "location", "start", "line") || null, level: lower(one, "annotationLevel"), title: said(one, "title"), message: said(one, "message") ?? "" })),
    places_total: number(check, "annotations", "totalCount") };
});

export const signingKeys = serviceAction("github.signing-key.list", {
  title: "GitHub · List signing keys", description: "List the public SSH keys the connected account uses to sign commits.",
  title_text: { key: "github.signing-key.list" }, description_text: { key: "github.signing-key.list.help" },
  account: { service_id: "github", methods: ["oauth", "token"] }, effect: "read", input: objectSchema({}), output: objectSchema({ login: str, keys: arraySchema(str) }),
}, async (_input, { request, refuse }) => {
  const { data: { login } } = await request("/user", { response: objectSchema({ login: str }) });
  // The public list: reading one's own by `/user` would need another permission for the same keys.
  const { data, hasNext } = await request(`/users/${encodeURIComponent(login)}/ssh_signing_keys?per_page=100`, { response: arraySchema(objectSchema({ key: str })) });
  if (hasNext) return refuse("upstream");
  return { login, keys: data.map(({ key }) => key.split(" ").slice(0, 2).join(" ")) };
});

export const pullReads = [pullList, pullRead, pullFile, pullDiscussion, checkRead, signingKeys];
