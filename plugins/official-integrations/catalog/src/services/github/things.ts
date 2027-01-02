import type { ActionAccount, ActionMetadata } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { IntegrationProviderItem, IntegrationProviderPort } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginMessageDeclaration, SourceReadPost } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { ConnectorMessage } from "@molis-ai/molis-work-contracts/services/connector-host";
import { isRecord, nullableSchema, objectSchema, type ServiceCall, serviceSubject } from "@molis-ai/molis-work-plugin-sdk";
import { accountFetch } from "../../account-fetch.js";
import { closed, readPost } from "../../catalog-entry.js";
import { str, stringSchema as text } from "../action-helpers.js";
import { inLine, parts, quoted } from "../thing-text.js";
import { classifyGithubLiveError, GithubLiveError, retryAfterAt, safeProviderTime, throwGithubResponseError, unsentRequest } from "./provider.js";
import { answer, at, counted, COUNTS, graphql, type Json, lower, number, problems, refusal, rows, said, unreadable, yes } from "./pull-actions.js";

/**
 * What of GitHub can be waited for beside the person's notifications (S-97): where one pull request, its checks or one issue stands, whatever happens to the pull requests of a
 * repository, and its latest release. Each is asked about by its name alone: `owner/repository#12`, for checks also `owner/repository@branch` or a commit, and
 * `owner/repository` for the last two.
 */
type Kind = "github_pull" | "github_pulls" | "github_checks" | "github_issue" | "github_release";
/** What is not public is shown only to an account that may read the repository, and GitHub says "not found" otherwise. */
const PRIVATE = { private_scopes: ["repo"] } as const;
export const THINGS = [
  { kind: "github_pull", icon: "git-branch", target: true, states: ["open", "merged", "closed"], state_words: { open: { key: "github.state.open" }, merged: { key: "github.state.merged" }, closed: { key: "github.state.closed" } }, ...PRIVATE },
  { kind: "github_pulls", icon: "git-branch", target: true, ...PRIVATE },
  { kind: "github_checks", icon: "git-branch", target: true, states: ["none", "running", "passed", "failed"],
    state_words: { none: { key: "github.state.no-checks" }, running: { key: "github.state.running" }, passed: { key: "github.state.passed" }, failed: { key: "github.state.failed" } }, ...PRIVATE },
  { kind: "github_issue", icon: "dot", target: true, states: ["open", "closed"], state_words: { open: { key: "github.state.open" }, closed: { key: "github.state.closed" } }, ...PRIVATE },
  { kind: "github_release", icon: "tag", target: true, ...PRIVATE },
] as const satisfies readonly (PluginMessageDeclaration & { readonly kind: Kind })[];

const NAME = /^(?<owner>[\w.-]+)\/(?<repository>[\w.-]+)(?:#(?<number>[1-9]\d{0,9})|@(?<ref>\S{1,250}))?$/u;
/** The thing of that name as a query asks for it; none where a kind has no such name. */
function asked(kind: Kind, name: string): Record<string, string | number | boolean> | undefined {
  const { owner, repository, number: n, ref } = NAME.exec(name)?.groups ?? {};
  if (!owner || !repository) return undefined;
  const of = { owner, repository };
  if (kind === "github_release" || kind === "github_pulls") return n || ref ? undefined : of;
  if (kind === "github_checks") return n || ref ? { ...of, number: Number(n ?? 0), ref: ref ?? "", pull: !!n } : undefined;
  return n ? { ...of, number: Number(n) } : undefined;
}

const PULL = "number title url state isDraft updatedAt";
const CHECKS = (fields: string) => `repository(owner:$owner,name:$repository){
 pullRequest(number:$number)@include(if:$pull){title url updatedAt commits(last:1){nodes{commit{...Checks}}}} object(expression:$ref)@skip(if:$pull){...Checks ...on Tag{target{...Checks}}}}}
fragment Checks on Commit{oid messageHeadline url committedDate statusCheckRollup{contexts(first:100){${COUNTS}${fields}}}}`;
const OF = "$owner:String!,$repository:String!", OF_CHECKS = `${OF},$number:Int!,$ref:String!,$pull:Boolean!`;
const RELEASES = "releases(first:10,orderBy:{field:CREATED_AT,direction:DESC}){nodes{tagName name url publishedAt isDraft isPrerelease";
/** Where it stands, and nothing of what is in it. */
const NOW: Record<Kind, string> = {
  github_pull: `query PullNow(${OF},$number:Int!){repository(owner:$owner,name:$repository){pullRequest(number:$number){${PULL}}}}`,
  github_pulls: `query PullsNow(${OF}){repository(owner:$owner,name:$repository){pullRequests(first:1,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number title url updatedAt}}}}`,
  github_checks: `query ChecksNow(${OF_CHECKS}){${CHECKS("")}`,
  github_issue: `query IssueNow(${OF},$number:Int!){repository(owner:$owner,name:$repository){issue(number:$number){number title url state updatedAt}}}`,
  github_release: `query ReleaseNow(${OF}){repository(owner:$owner,name:$repository){${RELEASES}}}}}`,
};
const API = "https://api.github.com/graphql", string = { type: "string" } as const, integer = { type: "integer" } as const;
const VARIABLES: Record<Kind, Parameters<typeof closed>[0]> = { github_pull: { owner: string, repository: string, number: integer }, github_issue: { owner: string, repository: string, number: integer },
  github_checks: { owner: string, repository: string, number: integer, ref: string, pull: { type: "boolean" } }, github_release: { owner: string, repository: string }, github_pulls: { owner: string, repository: string } };
export const thingReads: readonly SourceReadPost[] = THINGS.map(({ kind }) => readPost(API, { query: NOW[kind] }, { variables: closed(VARIABLES[kind]) }));

/** GitHub answers a name that leads nowhere with nothing, or with an error that says so. */
const why = (reply: unknown) => problems(reply).length ? refusal(reply) : "not_found";
/** That an account may not see the checks of a commit is not that there are none. */
const keptBack = (kind: Kind, reply: unknown): boolean => kind === "github_checks" && unreadable(reply, "statusCheckRollup");

interface Now { readonly title: string; readonly url: string; readonly at: string | null; readonly state?: string; readonly revision: string }
/** Of its checks one word: failed as soon as one failed, passed once all there are have ended, and told anew for each commit. */
function checksNow(repository: unknown): (Now & { readonly commit: Json; readonly counts: ReturnType<typeof counted> }) | undefined {
  const pull = at(repository, "pullRequest"), named = at(repository, "object"), commit = isRecord(pull) ? at(rows(pull, "commits")[0], "commit") : at(named, "target") ?? named, oid = said(commit, "oid");
  if (!isRecord(commit) || !oid) return undefined;
  const counts = counted(at(commit, "statusCheckRollup", "contexts")), state = counts.failed ? "failed" : counts.running ? "running" : counts.total ? "passed" : "none";
  return { title: said(pull, "title") ?? said(commit, "messageHeadline") ?? oid, url: said(pull, "url") ?? said(commit, "url") ?? "", at: said(pull, "updatedAt") ?? said(commit, "committedDate"), state, revision: `${oid}:${state}`, commit, counts };
}
/** The one that was published last, whenever it was drafted. */
const latestRelease = (repository: unknown): Json | undefined => rows(repository, "releases").filter(release => !yes(release, "isDraft") && said(release, "publishedAt")).sort((a, b) => said(a, "publishedAt")! < said(b, "publishedAt")! ? 1 : -1)[0];
/** Nothing of it is there yet. */
const NONE = "0";
/** Nothing where there is no such thing, or the account is not shown it. */
function standsNow(kind: Kind, name: string, repository: unknown): Now | undefined {
  if (!isRecord(repository)) return undefined;
  if (kind === "github_checks") return checksNow(repository);
  if (kind === "github_release") {
    const release = latestRelease(repository), tag = said(release, "tagName");
    return { title: said(release, "name") ?? tag ?? name, url: said(release, "url") ?? "", at: said(release, "publishedAt"), revision: release ? `${said(release, "publishedAt")} ${tag}` : NONE };
  }
  if (kind === "github_pulls") {
    const [latest] = rows(repository, "pullRequests"), updated = said(latest, "updatedAt");
    return { title: name, url: `https://github.com/${name}/pulls`, at: updated, revision: updated ? `${number(latest, "number")}@${updated}` : NONE };
  }
  const thing = at(repository, kind === "github_pull" ? "pullRequest" : "issue"), revision = said(thing, "updatedAt");
  return revision ? { title: said(thing, "title") ?? name, url: said(thing, "url") ?? "", at: revision, state: lower(thing, "state"), revision } : undefined;
}

/** Tells where the one thing stands each time that is another than it was, and that it is gone. */
export function createGithubThings(config: Readonly<Record<string, unknown>>): IntegrationProviderPort {
  const kind = THINGS.find(one => one.kind === config.kind)?.kind, name = String(config.target ?? ""), variables = kind && asked(kind, name);
  return {
    type: "github",
    async health() { return { ok: true, status: "connected", message: "" }; },
    async sync({ cursor }, control) {
      const before = isRecord(cursor) && typeof cursor.mark === "string" ? cursor.mark : undefined, now = new Date();
      try {
        // No such name leads anywhere: GitHub is not asked.
        if (!kind || !variables) throw new GithubLiveError("configuration");
        let response: Response;
        try { response = await accountFetch(control)(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: NOW[kind], variables }), redirect: "error" }); }
        catch (error) { throw unsentRequest(error); }
        if (!response.ok) throwGithubResponseError(response, now);
        const reply: unknown = await response.json().catch(() => { throw new GithubLiveError("provider", response.status); });
        const stands = keptBack(kind, reply) ? undefined : standsNow(kind, name, at(reply, "data", "repository")), missing = stands ? undefined : why(reply);
        if (missing === "rate_limited") throw new GithubLiveError("rate_limited", response.status, undefined, retryAfterAt(response, now));
        if (missing === "forbidden") throw new GithubLiveError("needs_auth", response.status);
        if (missing === "upstream") throw new GithubLiveError("provider", response.status);
        const mark = stands?.revision ?? "gone";
        // One that was taken back makes the one before it no new one.
        const told = mark === before || mark === NONE || kind === "github_release" && before !== undefined && before !== "gone" && mark < before;
        const message: ConnectorMessage = { kind, id: name, revision: mark, ...(stands ? stands.state ? { state: stands.state } : {} : { what: "gone" }) };
        return { ok: true, mode: "live", cursor: { mark: told && before !== undefined ? before : mark }, items: told ? [] : [{ externalId: `${kind}:${name}`, title: stands?.title ?? name, summary: "", url: stands?.url ?? "", occurredAt: stands?.at ?? now.toISOString(), message } as IntegrationProviderItem] };
      } catch (error) { return classifyGithubLiveError(error); }
    },
  };
}

const PEOPLE = "author{login}", SAID = `body createdAt ${PEOPLE}`;
const LAST = 20, LAST_IN_THREAD = 5;
/** One message as a model reads it: when, who, and then their words as they wrote them. */
const line = (row: Json, verdict = ""): string => { const words = said(row, "body"); return `- ${said(row, "createdAt") ?? said(row, "submittedAt") ?? "?"} ${said(row, "author", "login") ?? "somebody"}${verdict}: ${words ? `\n${quoted(words)}` : "(no words)"}`; };
const notHere = (thing: unknown, list: string): number => number(thing, list, "totalCount") - rows(thing, list).length;
/** The latest of a list, oldest first, with how many came before them. */
function listed(title: string, thing: unknown, list: string, each: (row: Json) => string = row => line(row)): string[] {
  const shown = rows(thing, list), before = notHere(thing, list);
  return shown.length ? [`${title}${before > 0 ? ` (the latest ${shown.length}; ${before} earlier ones are not here)` : ""}:\n${shown.map(each).join("\n")}`] : [];
}
type Said = { readonly title: string; readonly content: string; readonly revision: string; readonly url?: string };
/** Where the person sees it at GitHub itself. */
const page = (url: string): { readonly url?: string } => url.startsWith("https://") ? { url } : {};
const described = (thing: unknown): string | null => { const words = said(thing, "body") ?? said(thing, "description"); return words && `What its author wrote:\n${quoted(words)}`; };

/** The reader of one of these kinds: one fixed query, and its answer as text. */
const reader = (kind: Kind, id: string, words: Pick<ActionMetadata, "title" | "description" | "title_text" | "description_text">, query: string, tell: (repository: Json, name: string) => Said | undefined) => serviceSubject(id, kind, {
  ...words, account: graphql(query, Object.keys(VARIABLES[kind])) as ActionAccount & { send?: never },
}, async (name, { request, refuse }: ServiceCall) => {
  const variables = asked(kind, name);
  if (!variables) return refuse("not_found");
  const { data } = await request("/graphql", { parameters: variables, response: answer }), repository = at(data, "data", "repository");
  return !keptBack(kind, data) && isRecord(repository) && tell(repository, name) || refuse(why(data));
});

const pullReader = reader("github_pull", "github.pull.context", {
  title: "GitHub · Read a pull request as text", description: "Read what one pull request says now: its state, reviews and comments. Its subject id is <account>:<owner>/<repository>#<number>, with the connection id of the GitHub account.",
  title_text: { key: "github.pull.context" }, description_text: { key: "github.pull.context.help" },
},
  `query PullText(${OF},$number:Int!){repository(owner:$owner,name:$repository){pullRequest(number:$number){${PULL} body ${PEOPLE} reviewDecision reviews(last:${LAST}){totalCount nodes{state body submittedAt ${PEOPLE}}}
 comments(last:${LAST}){totalCount nodes{${SAID}}} reviewThreads(last:${LAST}){totalCount nodes{isResolved path comments(last:${LAST_IN_THREAD}){totalCount nodes{${SAID}}}}}}}}`, (repository, name) => {
    const pull = at(repository, "pullRequest"), now = standsNow("github_pull", name, repository);
    return now && { title: now.title, revision: now.revision, ...page(now.url), content: parts(`Pull request ${name}: ${now.title}`, `State: ${now.state}${yes(pull, "isDraft") ? ", a draft" : ""}. Review decision: ${said(pull, "reviewDecision")?.toLowerCase().replaceAll("_", " ") ?? "none"}. By ${said(pull, "author", "login") ?? "somebody"}.`, described(pull),
      listed("Reviews", pull, "reviews", row => line(row, ` (${lower(row, "state").replaceAll("_", " ")})`)), listed("Comments", pull, "comments"),
      listed("Comments on the code", pull, "reviewThreads", thread => `${inLine(said(thread, "path") ?? "?")}${yes(thread, "isResolved") ? " (resolved)" : ""}${notHere(thread, "comments") > 0 ? ` (${notHere(thread, "comments")} earlier ones are not here)` : ""}\n${rows(thread, "comments").map(row => line(row)).join("\n")}`)) };
  });
const issueReader = reader("github_issue", "github.issue.context", {
  title: "GitHub · Read an issue as text", description: "Read what one issue says now: its state, who it is assigned to and its comments. Its subject id is <account>:<owner>/<repository>#<number>, with the connection id of the GitHub account.",
  title_text: { key: "github.issue.context" }, description_text: { key: "github.issue.context.help" },
},
  `query IssueText(${OF},$number:Int!){repository(owner:$owner,name:$repository){issue(number:$number){number title url state updatedAt body ${PEOPLE} assignees(first:20){nodes{login}} comments(last:${LAST}){totalCount nodes{${SAID}}}}}}`, (repository, name) => {
    const issue = at(repository, "issue"), now = standsNow("github_issue", name, repository), assigned = rows(issue, "assignees").flatMap(one => said(one, "login") ?? []);
    return now && { title: now.title, revision: now.revision, ...page(now.url), content: parts(`Issue ${name}: ${now.title}`, `State: ${now.state}. Assigned to ${assigned.join(", ") || "nobody"}. By ${said(issue, "author", "login") ?? "somebody"}.`, described(issue), listed("Comments", issue, "comments")) };
  });
const checksReader = reader("github_checks", "github.checks.context", {
  title: "GitHub · Read the checks of a commit as text", description: "Read where the checks stand as one: none, running, passed or failed, and each of them. The subject id is <account>:<owner>/<repository>#<number> for the latest commit of a pull request, or <account>:<owner>/<repository>@<branch or commit>, with the connection id of the GitHub account.",
  title_text: { key: "github.checks.context" }, description_text: { key: "github.checks.context.help" },
},
  `query ChecksText(${OF_CHECKS}){${CHECKS(" totalCount nodes{__typename ...on CheckRun{name status conclusion title} ...on StatusContext{context state description}}")}`, (repository, name) => {
    const now = checksNow(repository);
    if (!now) return undefined;
    const { passed, failed, running, skipped, total } = now.counts;
    return { title: now.title, revision: now.revision, ...page(now.url), content: parts(`Checks of ${name}: ${now.state}`, `Commit ${said(now.commit, "oid")}. ${total} checks: ${passed} passed, ${failed} failed, ${running} running, ${skipped} skipped.`,
      rows(now.commit, "statusCheckRollup", "contexts").map(row => { const about = said(row, "title") ?? said(row, "description"); return `- ${inLine(said(row, "name") ?? said(row, "context") ?? "?")}: ${(said(row, "conclusion") ?? said(row, "state") ?? said(row, "status") ?? "?").toLowerCase()}${about ? ` (${inLine(about)})` : ""}`; }).join("\n"),
      notHere(at(now.commit, "statusCheckRollup"), "contexts") > 0 ? `${notHere(at(now.commit, "statusCheckRollup"), "contexts")} more are not listed here.` : null) };
  });
const releaseReader = reader("github_release", "github.release.context", {
  title: "GitHub · Read the latest release as text", description: "Read the latest release of a repository: its version and its notes. Its subject id is <account>:<owner>/<repository>, with the connection id of the GitHub account.",
  title_text: { key: "github.release.context" }, description_text: { key: "github.release.context.help" },
},
  `query ReleaseText(${OF}){repository(owner:$owner,name:$repository){${RELEASES} description}}}}`, (repository, name) => {
    const now = standsNow("github_release", name, repository)!, release = latestRelease(repository);
    return { title: release ? now.title : name, revision: now.revision, ...page(now.url), content: release ? parts(`The latest release of ${name}: ${said(release, "tagName")}${yes(release, "isPrerelease") ? " (a pre-release)" : ""}, published ${now.at}`, described(release)) : `${name} has released nothing yet.` };
  });

const pullsReader = reader("github_pulls", "github.pulls.context", {
  title: "GitHub · Read what happens to a repository's pull requests as text", description: "Read the pull requests of a repository that changed last, by any push, review or comment. Its subject id is <account>:<owner>/<repository>, with the connection id of the GitHub account.",
  title_text: { key: "github.pulls.context" }, description_text: { key: "github.pulls.context.help" },
}, `query PullsText(${OF}){repository(owner:$owner,name:$repository){pullRequests(first:${LAST},orderBy:{field:UPDATED_AT,direction:DESC}){totalCount nodes{number title state isDraft updatedAt ${PEOPLE}}}}}`, (repository, name) => {
  const { title, revision } = standsNow("github_pulls", name, repository)!;
  return { title, revision, content: parts(`The pull requests of ${name}, the one that changed last first`, rows(repository, "pullRequests").map(row => `- #${number(row, "number")} ${said(row, "title") ?? ""} (${lower(row, "state")}${yes(row, "isDraft") ? ", a draft" : ""}) by ${said(row, "author", "login") ?? "somebody"}, last changed ${said(row, "updatedAt") ?? "?"}`).join("\n") || "There are none yet.") };
});

const THREAD = objectSchema({ id: str, reason: text, updated_at: str, subject: objectSchema({ title: str, type: text, latest_comment_url: nullableSchema(text) }, ["title", "type"]), repository: objectSchema({ full_name: str }) });
const GITHUB_API = "https://api.github.com";
const notificationReader = serviceSubject("github.notification.context", "github_notification", {
  title: "GitHub · Read a notification as text", description: "Read one notification of the account: what it is about, why the person gets it (such as review_requested, mention or assign) and the latest comment there. Its subject id is <account>:<id of the notification>, with the connection id of the GitHub account.",
  title_text: { key: "github.notification.context" }, description_text: { key: "github.notification.context.help" }, account: { service_id: "github", methods: ["oauth", "token"] },
}, async (name, { request, refuse }) => {
  if (!/^\d{1,20}$/u.test(name)) return refuse("not_found");
  const headers = { accept: "application/vnd.github+json" }, { data: { reason, updated_at, subject, repository } } = await request(`/notifications/threads/${name}`, { headers, response: THREAD });
  const from = subject.latest_comment_url, path = typeof from === "string" && from.startsWith(`${GITHUB_API}/repos/`) ? from.slice(GITHUB_API.length) : undefined;
  const latest = path === undefined ? undefined : await request(path, { headers, response: objectSchema({ body: nullableSchema(text), user: nullableSchema(objectSchema({ login: text })) }, []) })
    // What is private is not shown to an account that may only read notifications.
    .catch((error: unknown) => { if (error instanceof ActionError && (error.kind === "not_found" || error.kind === "forbidden")) return null; throw error; });
  return { title: `${repository.full_name} · ${subject.title}`, revision: safeProviderTime(updated_at, updated_at), content: parts(`${subject.type} in ${repository.full_name}: ${subject.title}`, `Why it was sent: ${reason}`,
    latest === null ? "What was written there cannot be read with this account." : latest?.data.body ? `The latest there, by ${latest.data.user?.login ?? "somebody"}:\n${quoted(latest.data.body)}` : null) };
});
export const thingReaders = [notificationReader, pullReader, pullsReader, checksReader, issueReader, releaseReader];
