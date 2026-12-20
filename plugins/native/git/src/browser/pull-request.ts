import { selectResult, currentResult, fitAll } from "./result-selection.js";
import { branchesOf } from "./branches.js";
import { setOptions } from "./dom.js";
import { rememberForm } from "./form-drafts.js";
import { markOpenRow } from "./list.js";
import { fit, inFolder, request } from "./page.js";
import type { GitPage } from "./page.js";
import { paintSource, prepare } from "./source.js";
import type { PrSupportAnswer } from "./types.js";

const uiText = globalThis.t;
const support = new WeakMap<GitPage, "ready" | "blocked">();

/** Why a pull request cannot be opened from here, in the page's words. */
function reason(answer: Extract<PrSupportAnswer, { outcome: "pr-support" }>): string {
  switch (answer.tool) {
    case "ready": return "";
    case "missing": return uiText.text("git.pr.support-missing");
    case "unauthenticated": return uiText.text("git.host.pr-signin", { host: answer.host ?? "" });
    case "unsupported":
      if (answer.host !== null) return uiText.text("git.host.remote-elsewhere", { host: answer.host });
      if (answer.local_remote) return uiText.text("git.host.remote-local", { remote: answer.local_remote.name, url: answer.local_remote.url });
      return uiText.text("git.pr.support-no-remote");
  }
}

/** The target follows the repository's main branch unless the person picked one. */
export function paintPullRequest(page: GitPage): void {
  if (page.resultSelection.kind !== "pr" || !page.summary) return;
  const { summary, q } = page, others = branchesOf(page).filter(branch => branch !== summary.branch), picked = page.formDraft?.entry.value?.prBase;
  q("[data-git-pr-from]").textContent = summary.branch ?? "";
  setOptions(q("[data-git-pr-base]"), others, picked && others.includes(picked) ? picked : ["main", "master"].find(branch => others.includes(branch)));
  q<HTMLButtonElement>("[data-git-pr-create]").disabled = support.get(page) !== "ready" || page.busy || Boolean(page.waiting) || !others.length || !q<HTMLTextAreaElement>("[data-git-pr-title]").value.trim();
}

async function check(page: GitPage): Promise<void> {
  const selection = page.resultSelection, said = page.q("[data-git-pr-support]"), line = page.q("[data-git-pr-note]"), again = page.q<HTMLButtonElement>("[data-git-pr-check]");
  const show = (text: string) => { said.textContent = text; line.hidden = !text; };
  support.set(page, "blocked");
  again.hidden = false;
  again.disabled = true;
  const summary = page.summary;
  // What is not on the remote yet cannot be asked about there.
  if (summary && (!summary.upstream || summary.ahead > 0)) { again.hidden = true; show(uiText.text("git.error.pr-push-first")); paintPullRequest(page); return; }
  try {
    const answer = await request<PrSupportAnswer>(page, inFolder("/pr-support", page.workspace));
    if (!currentResult(page, selection)) return;
    if (answer.outcome === "pr-support") { support.set(page, answer.tool === "ready" ? "ready" : "blocked"); show(reason(answer)); }
    else { line.hidden = false; molisWorkRequest.show(said, answer, uiText.text("git.error.read-failed")); }
  } catch (error) {
    if (currentResult(page, selection)) { line.hidden = false; molisWorkRequest.show(said, error, uiText.text("git.error.read-failed")); }
  } finally { again.disabled = false; }
  paintPullRequest(page);
}

export async function openPullRequest(page: GitPage, source?: HTMLElement | null): Promise<void> {
  const { q } = page, title = q<HTMLTextAreaElement>("[data-git-pr-title]");
  selectResult(page, { kind: "pr" }, { source });
  q("[data-git-title]").textContent = uiText.text("git.op.pr-create");
  if (!title.value) { title.value = page.summary?.branch ?? ""; rememberForm(page); }
  fitAll(page, ["[data-git-pr-title]", "[data-git-pr-body]"]);
  markOpenRow(page);
  paintSource(page);
  await check(page);
}

export function installPullRequest(page: GitPage): void {
  const { lifetime, q } = page, title = q<HTMLTextAreaElement>("[data-git-pr-title]"), body = q<HTMLTextAreaElement>("[data-git-pr-body]");
  lifetime.listen(q("[data-git-pr-open]"), "click", event => void openPullRequest(page, event.currentTarget as HTMLElement));
  lifetime.listen(q("[data-git-pr-check]"), "click", () => void check(page));
  lifetime.listen(title, "input", () => { fit(title); paintPullRequest(page); });
  // A pull request's title is one line.
  lifetime.listen(title, "keydown", event => { const key = event as KeyboardEvent; if (key.key === "Enter" && !key.isComposing) { key.preventDefault(); body.focus(); } });
  lifetime.listen(body, "input", () => fit(body));
  lifetime.listen(q("[data-git-pr-create]"), "click", event => void prepare(page, {
    action: "pr-create", base: q<HTMLSelectElement>("[data-git-pr-base]").value, title: title.value, body: body.value, draft: q<HTMLInputElement>("[data-git-pr-draft]").checked,
  }, uiText.text("git.op.pr-create"), event.currentTarget as HTMLElement));
}
