import { createImeGuard, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { postChunkedJson } from "@molis-ai/molis-work-plugin-sdk/chunked-json";
import type { PullsAnswer, PullSend } from "../schemas.js";
import { rememberForm } from "./form-drafts.js";
import { home } from "./list.js";
import { currentResult, inFolder, request, selectResult, tell, type GitPage } from "./page.js";
import { askAccount, showPull } from "./pulls.js";
import { notKnown, whyNot } from "./pull-writes-view.js";
import { branchesOf, clearOutcome, finish, paintSource } from "./source.js";
import { setOptions } from "./workbench.js";

const uiText = globalThis.t;

/** One pull request being opened, for the branch the folder is on. It goes out from the platform's card, which stands where the form was. */
interface Opening {
  readonly workspace: string; readonly branch: string; clear: boolean; asking: AbortController | null; next: (() => void) | null;
  reading?: AbortSignal;
  /** The id is reused for this branch. Only the attempt seen after this card can settle this form. */
  submitted?: { readonly id: string; readonly attempted: string; readonly form: GitPage["formDraft"]; readonly title: string; readonly body: string };
}
const opening = new WeakMap<GitPage, Opening>();

const parts = (page: GitPage) => ({ title: page.q<HTMLTextAreaElement>("[data-git-pr-title]"), body: page.q<HTMLTextAreaElement>("[data-git-pr-body]"), base: page.q<HTMLSelectElement>("[data-git-pr-base]"),
  draft: page.q<HTMLInputElement>("[data-git-pr-draft]"), form: page.q("[data-git-pr-form]"), card: page.q("[data-git-pr-card]"), create: page.q<HTMLButtonElement>("[data-git-pr-create]") });

export function paintPullRequest(page: GitPage): void {
  const { summary } = page, held = opening.get(page);
  // Another folder or branch: what was being opened was not for this one.
  if (held && (held.workspace !== page.workspace || summary && summary.branch !== held.branch)) { held.asking?.abort(); opening.delete(page); }
  if (page.resultSelection.kind !== "pr" || !summary) return;
  const { title, base, form, card, create } = parts(page), now = opening.get(page), others = branchesOf(page).filter(branch => branch !== summary.branch), picked = page.formDraft?.entry.value?.prBase;
  // The same form, back on show with its branch known again. Resume only its interrupted reads.
  if (now?.reading?.aborted && page.lifetime.visible && !page.viewSignal?.aborted) { void look(page); return; }
  page.q("[data-git-pr-from]").textContent = summary.branch ?? "";
  setOptions(base, others, picked && others.includes(picked) ? picked : others.find(branch => branch === summary.main_branch));
  form.hidden = create.hidden = Boolean(now?.asking);
  card.hidden = !form.hidden;
  create.disabled = !now?.clear || !others.length || !title.value.trim();
}

/** What stands in the way, in one line, with the one thing to do about it. */
function say(page: GitPage, fill: string | ((target: HTMLElement) => void), next?: { readonly label: string; readonly go: () => void }): void {
  const now = opening.get(page), said = page.q("[data-git-pr-said]"), button = page.q<HTMLButtonElement>("[data-git-pr-next]");
  if (typeof fill === "string") said.textContent = fill; else fill(said);
  page.q("[data-git-pr-note]").hidden = !fill;
  button.hidden = !next;
  if (next) button.querySelector("span")!.textContent = next.label;
  if (now) now.next = next?.go ?? null;
}

const again = (page: GitPage) => ({ label: uiText.text("git.pr.check"), go: () => void look(page) });
const failed = (page: GitPage, error: unknown) => say(page, target => molisWorkRequest.show(target, error, uiText.text("git.error.read-failed")), again(page));

/** Whether a pull request can be opened from this branch now, and what became of the last one asked for. */
async function look(page: GitPage): Promise<void> {
  const selection = page.resultSelection, { summary, workspace } = page;
  if (!summary?.branch || opening.get(page)?.asking) return;
  const now: Opening = { workspace, branch: summary.branch, clear: false, asking: null, next: null }, here = () => opening.get(page) === now && currentResult(page, selection);
  opening.set(page, now);
  say(page, "");
  paintPullRequest(page);
  if (summary.upstream_gone) { say(page, uiText.text("git.error.upstream-gone")); return; }
  if (!summary.upstream || summary.ahead > 0) { say(page, uiText.text("git.error.pr-push-first")); return; }
  if (page.viewSignal) now.reading = page.viewSignal;
  try {
    const pulls = await request<PullsAnswer>(page, inFolder("/pulls", workspace));
    if (!here()) return;
    switch (pulls.state) {
      case "none": say(page, uiText.text("git.pr.not-on-github")); return;
      case "elsewhere": say(page, pulls.alias ? uiText.text("git.pulls.alias", { host: pulls.host }) : uiText.text("git.pr.elsewhere", { host: pulls.host })); return;
      case "denied": { const repository = `${pulls.repository.owner}/${pulls.repository.name}`; say(page, pulls.account ? uiText.text("git.pulls.denied", { account: pulls.account, repository }) : uiText.text("git.pulls.denied-anyone", { repository }), again(page)); return; }
      case "connect": case "reconnect": {
        const reconnect = pulls.state === "reconnect", account = async () => { if (await askAccount(page, page.q("[data-git-pr-account]"), page.lifetime.signal)) void look(page); };
        say(page, uiText.text(reconnect ? "git.pr.reconnect" : "git.pr.connect"), { label: uiText.text(reconnect ? "git.pulls.reconnect-do" : "git.pulls.connect-do"), go: () => void account().catch((error: unknown) => { if (here() && !isAbort(error)) failed(page, error); }) });
        return;
      }
    }
    const open = pulls.open.find(pull => pull.here);
    if (open) { opening.delete(page); home(page); tell(page, uiText.text("git.pr.already", { number: open.number })); void showPull(page, open.number); return; }
    const { sends } = await request<{ sends: PullSend[] }>(page, inFolder("/pulls/sends", workspace)), pushed = summary.upstream.slice(summary.upstream.indexOf("/") + 1);
    if (!here()) return;
    settle(page, now, sends.find(send => send.kind === "create" && send.target.slice(send.target.indexOf(":") + 1) === pushed));
  } catch (error) { if (here() && !isAbort(error)) failed(page, error); }
  finally { if (!now.reading?.aborted) delete now.reading; }
}

/** The form is there to send from, unless it is not known whether the last one arrived: GitHub is asked first. */
function settle(page: GitPage, now: Opening, send: PullSend | undefined): void {
  if (send && send.state !== "waiting") {
    // GitHub keeps one pull request from a branch: said not to be there, it can be sent again and never opens a second.
    const unsure = send.problem === "unsure";
    say(page, unsure ? target => {
      const look = document.createElement("a"); look.href = send.place_url; look.target = "_blank"; look.rel = "noopener noreferrer"; look.textContent = uiText.text("git.sends.look");
      look.addEventListener("click", event => { if (!globalThis.molisWorkOpenExternalUrl) return; event.preventDefault(); void globalThis.molisWorkOpenExternalUrl(look.href); });
      target.replaceChildren(uiText.text("git.sends.unsure"), " ", look);
    } : notKnown(send),
      { label: unsure ? uiText.text("git.sends.absent") : uiText.text("git.sends.check"), go: () => void check(page, now, send.id, unsure) });
  } else { now.clear = true; say(page, send ? whyNot(send) : ""); }
  paintPullRequest(page);
}

const checkFailed = (page: GitPage, now: Opening, id: string) => say(page, uiText.text("git.sends.check-failed"),
  { label: uiText.text("git.sends.check"), go: () => void check(page, now, id) });

async function check(page: GitPage, now: Opening, id: string, absent = false): Promise<void> {
  say(page, uiText.text("git.sends.checking"));
  try { arrive(page, now, (await request<{ send: PullSend }>(page, "/pulls/sends/check", "POST", { id, ...(absent ? { absent } : {}) })).send); }
  catch (error) { if (opening.get(page) === now && !isAbort(error)) checkFailed(page, now, id); }
}

/** Opened, it is shown in its place in the list; anything else leaves the person at the form. */
function arrive(page: GitPage, now: Opening, send: PullSend): void {
  if (opening.get(page) !== now || now.workspace !== page.workspace) return;
  if (now.submitted && (now.submitted.id !== send.id || now.submitted.attempted !== send.attempted_at || send.state === "waiting")) delete now.submitted;
  if (send.state !== "sent") { settle(page, now, send); return; }
  const { title, body } = parts(page), there = page.resultSelection.kind === "pr", number = send.result?.number ?? null;
  opening.delete(page);
  const draft = now.submitted;
  if (draft && draft.form === page.formDraft && title.value === draft.title && body.value === draft.body) {
    title.value = body.value = "";
    rememberForm(page);
  }
  clearOutcome(page);
  finish(page, "pr", send.result?.url ? uiText.text("git.pr.opened", { url: send.result.url }) : "");
  if (!there) return;
  home(page);
  if (number !== null) void showPull(page, number); else page.hooks.readPulls(true);
}

async function create(page: GitPage): Promise<void> {
  const now = opening.get(page), { title, body, base, draft, card } = parts(page);
  if (!now?.clear || now.asking) return;
  const form = page.formDraft, asking = new AbortController(), signal = AbortSignal.any([asking.signal, page.lifetime.signal]), what = { kind: "create", title: title.value, body: body.value, base: base.value, draft: draft.checked };
  now.asking = asking;
  say(page, "");
  card.textContent = uiText.text("git.sends.preparing");
  paintPullRequest(page);
  let send: PullSend | null = null, decided: string | null = null, problem: unknown = null;
  try {
    ({ send } = await postChunkedJson({ workspace_id: now.workspace, what }, sent => request<{ send: PullSend }>(page, "/pulls/sends", "POST", sent)));
    signal.throwIfAborted();
    card.textContent = "";
    const { status } = await page.host.sendCard(card, { action: "git.pulls.send", request_id: send.id }, { signal });
    // What became of it: opened, refused, or cut off on the way and looked for at once.
    if (status === "decided") {
      decided = send.id;
      now.clear = false;
      send = (await request<{ send: PullSend }>(page, "/pulls/sends/check", "POST", { id: decided })).send;
      if (send.id === decided && send.attempted_at) now.submitted = { id: decided, attempted: send.attempted_at, form, title: what.title, body: what.body };
    } else send = null;
  } catch (error) { problem = error; }
  finally { now.asking = null; card.textContent = ""; }
  if (opening.get(page) !== now || !page.lifetime.alive) return;
  paintPullRequest(page);
  if (problem) {
    if (decided) checkFailed(page, now, decided);
    else if (!isAbort(problem)) failed(page, problem);
  } else if (send) arrive(page, now, send);
}

export async function openPullRequest(page: GitPage, source?: HTMLElement | null): Promise<void> {
  const { title, body } = parts(page);
  selectResult(page, { kind: "pr" }, { source });
  page.q("[data-git-title]").textContent = uiText.text("git.op.pr-create");
  if (!title.value) { title.value = page.summary?.branch ?? ""; rememberForm(page); }
  for (const field of [title, body]) window.molisFit?.(field);
  paintSource(page);
  await look(page);
}

export function installPullRequest(page: GitPage): void {
  const { lifetime } = page, { title, body, create: button } = parts(page), titleIme = createImeGuard();
  titleIme.bind(title, lifetime.signal);
  lifetime.listen(page.q("[data-git-pr-open]"), "click", event => void openPullRequest(page, event.currentTarget as HTMLElement));
  lifetime.listen(page.q("[data-git-pr-next]"), "click", () => opening.get(page)?.next?.());
  for (const field of [title, body]) lifetime.listen(field, "input", () => {
    const now = opening.get(page);
    if (now) delete now.submitted;
    if (field === title) paintPullRequest(page);
  });
  lifetime.listen(title, "keydown", event => { const key = event as KeyboardEvent; if (key.key === "Enter" && !titleIme.isActive(key)) { key.preventDefault(); body.focus(); } });
  lifetime.listen(button, "click", () => void create(page));
}
