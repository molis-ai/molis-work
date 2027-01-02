import type { OAuthNetworkAnswer } from "./oauth-network.js";

/** What GitHub says of one repository to who waits for something there: a pull request with its checks, an issue, releases and the account's notifications. Tests change it as they go. */
export function githubThings() {
  const world = {
    pull: { state: "OPEN", updatedAt: "2026-12-30T01:00:00Z", title: "加上外带窗口", comments: [] as { body: string; createdAt: string; author: { login: string } }[], body: "客人可以到窗口取。", /** The files that were commented on. */ threads: [] as string[] },
    /** The checks of the latest commit, by how many stand so. */
    checks: { oid: "a1", counts: [] as { state: string; count: number }[] } as { oid: string; counts: { state: string; count: number }[]; /** The account may not see them, which GitHub says beside the rest. */ kept_back?: true; /** How many more there are than it lists. */ more?: number },
    issue: { state: "OPEN", updatedAt: "2026-12-30T01:00:00Z" },
    releases: [] as { tagName: string; name: string; description: string; publishedAt: string; isDraft: boolean }[],
    notifications: [] as { id: string; updated_at: string; reason: string; title: string; comment: string }[],
    /** Nothing of it is public, and the account was not let in. */
    hidden: false,
    login: "linwan",
    /** How many notifications GitHub gives on one page. */
    page: 50,
    status: 200,
    asked: [] as string[],
  };
  const page = (nodes: object[], more = 0) => ({ totalCount: nodes.length + more, nodes });
  const beside = () => world.checks.kept_back ? { errors: [{ type: "FORBIDDEN", path: ["repository", "pullRequest", "commits", "nodes", 0, "commit", "statusCheckRollup"] }] } : {};
  const commit = () => ({ oid: world.checks.oid, messageHeadline: "外带窗口", url: "https://github.com/corner/shop/commit/a1", committedDate: "2026-12-30T01:00:00Z",
    statusCheckRollup: world.checks.counts.length && !world.checks.kept_back ? { contexts: { checkRunCountsByState: world.checks.counts, statusContextCountsByState: [], ...page(world.checks.counts.map(({ state }, at) => ({ __typename: "CheckRun", name: `检查 ${at + 1}`, status: "COMPLETED", conclusion: state, title: null })), world.checks.more) } } : null });
  const answer: OAuthNetworkAnswer = (url, { body }) => {
    const { pathname } = new URL(url), json = (value: unknown, headers: Record<string, string> = {}) => Response.json(value, { status: world.status, headers });
    if (pathname === "/graphql") {
      const { query, variables } = JSON.parse(body) as { query: string; variables: { number?: number; ref?: string; pull?: boolean } }, name = /^query (\w+)/u.exec(query)![1]!;
      world.asked.push(name);
      if (world.hidden) return json({ data: { repository: null }, errors: [{ type: "NOT_FOUND", path: ["repository"] }] });
      if (name.startsWith("Release")) return json({ data: { repository: { releases: page(world.releases.map(one => ({ ...one, url: `https://github.com/corner/shop/releases/${one.tagName}`, isPrerelease: false }))) } } });
      if (name.startsWith("Pulls")) { const { title, state, updatedAt } = world.pull; return json({ data: { repository: { pullRequests: page([{ number: 12, title, url: "https://github.com/corner/shop/pull/12", state, updatedAt, isDraft: false, author: { login: "linwan" } }]) } } }); }
      if (variables.pull === false) return json({ data: { repository: { object: variables.ref === "main" ? commit() : variables.ref === "shop@1.0.0" ? { target: commit() } : null } }, ...beside() });
      if (variables.number !== 12) return json({ data: { repository: { pullRequest: null, issue: null } }, errors: [{ type: "NOT_FOUND", path: ["repository", "pullRequest"] }] });
      const { comments, body: words, threads: _threads, ...pull } = world.pull, of = { number: 12, url: "https://github.com/corner/shop/pull/12", body: words, author: { login: "linwan" } };
      return json({ data: { repository: { pullRequest: { ...of, ...pull, isDraft: false, reviewDecision: null, commits: { nodes: [{ commit: commit() }] }, comments: page(comments), reviews: page([]), reviewThreads: page(world.pull.threads.map(path => ({ isResolved: false, path, comments: page(comments.slice(0, 1)) }))) },
        issue: { ...of, title: "窗口几点关", ...world.issue, assignees: page([{ login: "linwan" }]), comments: page([]) } } }, ...beside() });
    }
    world.asked.push(pathname);
    if (pathname === "/user") return json({ id: 7, login: world.login }, { "x-oauth-scopes": "notifications, read:user" });
    const at = Number(new URL(url).searchParams.get("page") ?? 1), more = world.notifications.length > at * world.page;
    if (pathname === "/notifications") return json(world.notifications.slice((at - 1) * world.page, at * world.page).map(({ id, updated_at, reason, title }) => ({ id, updated_at, reason, unread: true, subject: { title, type: "PullRequest", url: "https://api.github.com/repos/corner/shop/pulls/12" }, repository: { full_name: "corner/shop", html_url: "https://github.com/corner/shop" } })), { "x-poll-interval": "1", ...(more ? { link: `<https://api.github.com/notifications?all=false&participating=false&per_page=50&page=${at + 1}>; rel="next"` } : {}) });
    const thread = /^\/notifications\/threads\/(\d+)$/u.exec(pathname)?.[1], one = world.notifications.find(({ id }) => id === thread);
    if (one) return json({ id: one.id, reason: one.reason, updated_at: one.updated_at, subject: { title: one.title, type: "PullRequest", latest_comment_url: `https://api.github.com/repos/corner/shop/issues/comments/${one.id}` }, repository: { full_name: "corner/shop" } });
    const comment = world.notifications.find(({ id }) => pathname === `/repos/corner/shop/issues/comments/${id}`);
    return comment ? json({ body: comment.comment, user: { login: "lixiang" } }) : Response.json({ message: "Not Found" }, { status: 404 });
  };
  return { world, answer };
}
