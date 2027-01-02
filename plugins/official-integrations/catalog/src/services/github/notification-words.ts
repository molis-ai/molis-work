import { githubLocales } from "../../locale-files.js";
import { serviceWords } from "../../provider-words.js";

export const { says: githubSays } = serviceWords("07f1ab23-3499-4e60-b804-8c6150d9c277", "github", githubLocales);

// GitHub sends stable codes. Keep them in tags and attention details, and give readers the corresponding labels.
function reasonLabel(reason: string) {
  switch (reason) {
    case "approval_requested": return githubSays("github.notice.approval");
    case "assign": return githubSays("github.notice.assign");
    case "author": return githubSays("github.notice.author");
    case "ci_activity": return githubSays("github.notice.ci");
    case "comment": return githubSays("github.notice.comment");
    case "invitation": return githubSays("github.notice.invitation");
    case "manual": return githubSays("github.notice.manual");
    case "mention": return githubSays("github.notice.mention");
    case "review_requested": return githubSays("github.notice.review");
    case "security_alert": return githubSays("github.notice.security");
    case "state_change": return githubSays("github.notice.state");
    case "subscribed": return githubSays("github.notice.subscribed");
    case "team_mention": return githubSays("github.notice.team");
    default: return githubSays("github.notice.other");
  }
}

function subjectLabel(subject: string) {
  switch (subject) {
    case "PullRequest": return githubSays("github.notice.type-pr");
    case "Issue": return githubSays("github.notice.type-issue");
    case "Release": return githubSays("github.notice.type-release");
    case "Discussion": return githubSays("github.notice.type-discussion");
    case "Commit": return githubSays("github.notice.type-commit");
    case "CheckSuite":
    case "CheckRun": return githubSays("github.notice.type-check");
    default: return githubSays("github.notice.type-other");
  }
}

export function noticeText(repository: string, subject: string, reason: string, unread: unknown) {
  const labels = { repository, reason: reasonLabel(reason), type: subjectLabel(subject) };
  const state = unread === true ? githubSays("github.notice.unread")
    : unread === false ? githubSays("github.notice.read") : githubSays("github.notice.status-unknown");
  return { summary: githubSays("github.notice.overview", labels), body: githubSays("github.notice.detail", { ...labels, state }) };
}
