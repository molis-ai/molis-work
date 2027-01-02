import { createImeGuard, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc, icon, renderSettingRow } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { KeyKnown, SigningView } from "../schemas.js";
import { begin, inFolder, placePopover, request, type GitPage } from "./page.js";
import { installNotes, leaveNotes, placeNotes } from "./notes.js";
import { ask, refreshPrepared } from "./source.js";

const uiText = globalThis.t;

type Identity = NonNullable<SigningView["identity"]>;
/** What the box shows: the project's choice, whether GitHub lists the chosen key (`undefined` while it is asked), and what is typed but not saved. */
export interface Shown { readonly view: SigningView; known: boolean | null | undefined; typed?: Identity }
const shown = new WeakMap<GitPage, Shown>();
const COMMITS = new Set(["commit", "commit-push", "merge", "pull"]), COMMIT_TOOLS = new Set(["git-commit", "git-commit-push", "git-merge", "git-pull"]);
/** Whether what waits makes a commit, and can be asked again with another signature. */
const canResign = (page: GitPage): boolean => page.waiting?.outcome === "pending" && page.asked?.reviewId === page.waiting.reviewId && COMMITS.has(page.asked.operation.action);

const seal = (good: boolean, words: string) => `<span class="git-seal"${good ? "" : " data-no"}>${icon(good ? "check" : "alert")}${words}</span>`;

function signedNow({ view, known }: Shown): string {
  if (view.how === "none") return "";
  if (view.how === "git") return view.configured.signs_with ? seal(true, uiText("git.signing.git-signs", { key: view.configured.signs_with })) : seal(false, uiText("git.signing.git-unsigned"));
  if (!view.key!.held) return seal(false, uiText("git.signing.key-gone"));
  return known === undefined ? `<span class="git-seal">${uiText("git.signing.asking")}</span>` : known === null ? seal(false, uiText("git.signing.unread")) : known ? seal(true, uiText("git.signing.known")) : seal(false, uiText("git.signing.unknown"));
}

/** Two keys may carry one name; the start of the fingerprint is what `ssh-add -l` and GitHub show beside it. */
const keyWords = (key: SigningView["keys"][number]) => uiText("git.signing.ssh", { key: key.name || key.public_key.split(" ")[0]!, fingerprint: key.fingerprint.slice(0, 15) });

/** The part GitHub's answer changes, drawn on its own so that it leaves what is being typed alone. */
function howHtml(state: Shown): string {
  const { view, known } = state, chosen = view.how === "ssh" ? "ssh:" + view.key!.public_key : view.how;
  const keys = view.how === "ssh" && !view.key!.held ? [view.key!, ...view.keys] : view.keys;
  const option = (value: string, label: string) => `<option value="${esc(value)}"${value === chosen ? " selected" : ""}>${label}</option>`;
  const missing = view.missing === "git-too-old" ? uiText.text("git.signing.git-too-old") : view.missing === "no-agent" ? uiText.text("git.signing.no-agent") : view.keys.length ? undefined : uiText.text("git.signing.no-keys");
  return `${renderSettingRow({ name: uiText.text("git.signing.how"), ...(missing ? { hint: missing } : {}), detail: signedNow(state), control: `<select class="mw-select mw-select--sm" data-git-signing-how aria-label="${uiText("git.signing.how")}">${
      keys.map(key => option("ssh:" + key.public_key, keyWords(key))).join("")}${option("git", uiText("git.signing.as-git"))}${option("none", uiText("git.signing.none"))}</select>` })}
    ${view.how === "ssh" && known === false ? renderSettingRow({ name: uiText.text("git.signing.add"), hint: uiText.text("git.signing.add-hint"), control: `<button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-git-key-copy><span>${uiText("git.signing.copy")}</span></button><a class="mw-btn mw-btn--secondary mw-btn--sm" href="https://github.com/settings/ssh/new" target="_blank" rel="noopener noreferrer">${uiText("git.signing.open-github")}</a>` }) : ""}`;
}

/** Whether what is typed is something else to save. Both or neither: half an identity waits for the other half. */
function changed({ typed, view: { identity } }: Shown): boolean {
  const name = typed?.name.trim(), email = typed?.email.trim();
  return typed !== undefined && !name === !email && (name !== (identity?.name ?? "") || email !== (identity?.email ?? ""));
}

export function signingHtml(state: Shown): string {
  const { configured, identity } = state.view, by = configured.identity ? `${configured.identity.name} <${configured.identity.email}>` : null;
  const field = (name: "name" | "email", label: string) => `<input class="mw-input mw-input--sm" data-git-identity="${name}" aria-label="${label}" placeholder="${esc(configured.identity?.[name] ?? uiText.text("git.signing.not-set"))}" value="${esc((state.typed ?? identity)?.[name] ?? "")}" autocomplete="off" spellcheck="false">`;
  return `<header><h2>${uiText("git.signing.title")}</h2><small>${uiText("git.signing.scope")}</small><button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only" data-git-signing-close aria-label="${uiText("git.signing.close")}">${icon("x")}</button></header>
    <div data-git-signing-key>${howHtml(state)}</div>
    ${renderSettingRow({ name: uiText.text("git.signing.identity"), hint: by ? uiText.text("git.signing.identity-default", { who: by }) : uiText.text("git.signing.identity-missing"), detail: identity ? `<span>${uiText("git.signing.identity-verify")}</span>` : "", control: `<span class="git-identity">${field("name", uiText("git.signing.name"))}${field("email", uiText("git.signing.email"))}<button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-git-identity-save${changed(state) ? "" : " hidden"}><span>${uiText("git.signing.save")}</span></button></span>` })}
    <p class="git-say" data-git-signing-say role="status"></p><div data-git-notes></div>`;
}

const box = (page: GitPage) => page.q("[data-git-signing]");
/** Offered beside a review that still waits; once it is decided, the choice opened there goes with the offer. */
export function paintResigning(page: GitPage): void {
  const offered = canResign(page), element = box(page);
  page.q("[data-git-signing-change]").hidden = !offered;
  if (!offered && element.hasAttribute("data-inline")) { element.hidden = true; leaveNotes(page); }
  // What was said of asking again belongs to the card that waited; when it could not be asked, it stays until another is opened.
  if (!offered && page.asked) page.q("[data-git-signing-said]").replaceChildren();
}
function draw(page: GitPage, only?: "key"): void {
  const state = shown.get(page), element = box(page);
  if (!state || element.hidden) return;
  const at = document.activeElement, into = only ? element.querySelector<HTMLElement>("[data-git-signing-key]")! : element, held = at !== null && into.contains(at);
  into.innerHTML = only ? howHtml(state) : signingHtml(state);
  if (!only) placeNotes(page);
  if (!held) return;
  if (at.matches("[data-git-identity-save]")) into.querySelector<HTMLElement>("[data-git-identity=email]")!.focus({ preventScroll: true });
  else if (at instanceof HTMLInputElement && at.dataset.gitIdentity) {
    const field = into.querySelector<HTMLInputElement>(`[data-git-identity=${at.dataset.gitIdentity}]`)!;
    field.focus({ preventScroll: true });
    field.setSelectionRange(at.selectionStart, at.selectionEnd);
  } else into.querySelector<HTMLElement>("[data-git-signing-how]")!.focus({ preventScroll: true });
}

/** Asked only for a key chosen here. The account's key list cannot predict a commit's verification status. */
async function askGithub(page: GitPage): Promise<void> {
  const state = shown.get(page);
  if (!state || state.view.how !== "ssh" || !state.view.key!.held) return;
  try { state.known = (await request<KeyKnown>(page, "/signing/known?" + new URLSearchParams({ public_key: state.view.key!.public_key }))).known; }
  catch (error) { if (isAbort(error)) return; state.known = null; }
  if (shown.get(page) === state) draw(page, "key");
}

/** Over the page under what opened it; or, at a review, in the page's flow above it: the review card is the platform's and covers whatever lies over its place. */
async function open(page: GitPage, by: HTMLElement): Promise<void> {
  const element = box(page), inFlow = by.closest("[data-git-signing-place]");
  (inFlow ?? page.host.root).append(element);
  element.toggleAttribute("data-inline", inFlow !== null);
  element.hidden = false;
  element.innerHTML = `<p class="git-say" role="status">${uiText("git.signing.reading")}</p>`;
  if (inFlow) { element.style.left = ""; element.style.removeProperty("--git-pop-top"); }
  else placePopover(page, element, by);
  try {
    const typed = shown.get(page)?.typed;
    shown.set(page, { view: await request<SigningView>(page, inFolder("/signing", page.workspace)), known: undefined, ...(typed ? { typed } : {}) });
    draw(page);
    element.querySelector<HTMLElement>("[data-git-signing-how]")?.focus({ preventScroll: true });
    await askGithub(page);
  } catch (error) {
    if (isAbort(error)) return;
    molisWorkRequest.show(element.querySelector<HTMLElement>(".git-say")!, error, uiText.text("git.error.read-failed"));
    // What is heard on GitHub can be turned off, however commits are signed here.
    if (!element.querySelector("[data-git-notes]")) element.insertAdjacentHTML("beforeend", "<div data-git-notes></div>");
    placeNotes(page);
  }
}

/** Saves the choice, then asks again for what waits: a review cannot be changed, so the old one is taken back first. */
async function save(page: GitPage, change: { how?: string; public_key?: string; identity?: Identity | null }): Promise<void> {
  const state = shown.get(page);
  if (!state) return;
  const { view } = state, end = begin(page), how = change.how ?? view.how;
  try {
    const next = await request<SigningView>(page, "/signing", "POST", { workspace_id: page.workspace, how, ...(how === "ssh" ? { public_key: change.public_key ?? view.key!.public_key } : {}), identity: change.identity === undefined ? view.identity : change.identity });
    // What was typed is saved now, unless it is only half there or was changed again since.
    const typed = shown.get(page)?.typed, kept = change.identity !== undefined && (change.identity === null ? !typed?.name.trim() && !typed?.email.trim() : typed?.name.trim() === change.identity.name && typed.email.trim() === change.identity.email);
    shown.set(page, { view: next, known: next.key?.public_key === view.key?.public_key ? state.known : undefined, ...(typed && !kept ? { typed } : {}) });
    draw(page);
    if (canResign(page)) await askAgain(page);
    // Asked before the page was loaded again, or from elsewhere: that card cannot be asked again from here, and stays.
    else if (page.waiting?.outcome === "pending" && COMMIT_TOOLS.has(page.records.find(record => record.review_id === page.waiting!.reviewId)?.tool ?? "")) box(page).querySelector<HTMLElement>("[data-git-signing-say]")!.textContent = uiText.text("git.signing.waiting-stays");
  } catch (error) {
    if (!isAbort(error)) { draw(page); const say = box(page).querySelector<HTMLElement>("[data-git-signing-say]"); if (say) molisWorkRequest.show(say, error, uiText.text("git.error.command-failed")); }
  } finally { end(); }
  void askGithub(page);
}

async function askAgain(page: GitPage): Promise<void> {
  const { asked } = page;
  if (!asked) return;
  const { withdrawn } = await request<{ withdrawn: boolean }>(page, "/operations/withdraw", "POST", { review_id: asked.reviewId });
  // Decided a moment before: that decision stands, and the page goes on from it.
  if (!withdrawn) { await refreshPrepared(page); return; }
  page.waiting = null; page.lastPrepared = null; page.asked = null;
  // Choosing how it is signed is no word to commit: the new card waits as the old one did.
  const refused = await ask(page, asked.operation, asked.title, undefined, undefined, false), said = page.q("[data-git-signing-said]"), again = page.asked !== null;
  if (!page.lifetime.alive) return;
  // The choice made way for the new card (`paintResigning`), and the focus goes back to what opened it. The old card is gone either way.
  const words = document.createElement("p"), why = document.createElement("p");
  words.className = why.className = "git-say";
  words.textContent = again ? uiText.text("git.signing.asked-again") : uiText.text("git.signing.not-asked-again");
  said.replaceChildren(words, ...(refused ? [why] : []));
  if (refused) molisWorkRequest.show(why, refused.error, uiText.text("git.error.command-failed"));
  if (again && box(page).hasAttribute("data-inline")) page.q("[data-git-signing-change]").focus({ preventScroll: true });
}

export function installSigning(page: GitPage): void {
  const { lifetime, host, q } = page, element = box(page), more = host.root.querySelector<HTMLElement>(".git-more > summary")!, change = q("[data-git-signing-change]");
  const inline = () => element.hasAttribute("data-inline");
  const close = (focus = true) => { if (element.hidden) return; element.hidden = true; leaveNotes(page); if (focus) (inline() ? change : more).focus({ preventScroll: true }); };
  installNotes(page);
  const ime = createImeGuard();
  ime.bind(element, lifetime.signal);
  lifetime.listen(q("[data-git-signing-open]"), "click", () => void open(page, more));
  lifetime.listen(window, "resize", () => { if (!element.hidden && !inline()) placePopover(page, element, more); });
  lifetime.listen(change, "click", () => { if (inline() && !element.hidden) close(); else void open(page, change); });
  lifetime.listen(element, "keydown", event => {
    const key = event as KeyboardEvent;
    if (ime.isActive(key)) return;
    if (key.key === "Escape") { key.preventDefault(); key.stopPropagation(); close(); }
    else if (key.key === "Enter" && (key.target as HTMLElement).matches("[data-git-identity]")) { key.preventDefault(); saveIdentity(); }
  });
  lifetime.listen(element, "click", event => {
    const target = event.target as Element;
    if (target.closest("[data-git-signing-close]")) { close(); return; }
    if (target.closest("[data-git-identity-save]")) { saveIdentity(); return; }
    const copy = target.closest<HTMLButtonElement>("[data-git-key-copy]"), key = shown.get(page)?.view.key;
    if (copy && key) {
      const text = `${key.public_key} ${key.name}`.trim(), say = element.querySelector<HTMLElement>("[data-git-signing-say]")!;
      if (copy.ariaBusy === "true") return;
      delete copy.dataset.copy;
      say.replaceChildren();
      void (async () => {
        const ok = await window.molisCopy?.(copy, text, { done: uiText.text("git.signing.copied"), failed: uiText.text("git.signing.copy-failed") });
        if (ok || !copy.isConnected || shown.get(page)?.view.key !== key) return;
        const manual = document.createElement("textarea");
        manual.readOnly = true; manual.value = text; manual.className = "mw-textarea";
        manual.setAttribute("aria-label", uiText.text("git.signing.copy"));
        say.replaceChildren(uiText.text("git.signing.manual-copy"), manual);
      })();
      return;
    }
    const link = target.closest<HTMLAnchorElement>("a[href]");
    if (link && globalThis.molisWorkOpenExternalUrl) { event.preventDefault(); void globalThis.molisWorkOpenExternalUrl(link.href); }
  });
  const typed = (): Identity => { const [name, email] = ["name", "email"].map(part => element.querySelector<HTMLInputElement>(`[data-git-identity=${part}]`)!.value); return { name: name!, email: email! }; };
  // A name and its address are one thing: they are saved together, when the person says so, and never half of each.
  const saveIdentity = () => { const state = shown.get(page); if (state && changed(state)) { const name = state.typed!.name.trim(), email = state.typed!.email.trim(); void save(page, { identity: name ? { name, email } : null }); } };
  lifetime.listen(element, "input", event => {
    const state = shown.get(page);
    if (!state || !(event.target as Element).matches("[data-git-identity]")) return;
    state.typed = typed();
    element.querySelector<HTMLElement>("[data-git-identity-save]")!.hidden = !changed(state);
  });
  lifetime.listen(element, "change", event => {
    const target = event.target as HTMLSelectElement;
    if (target.matches("[data-git-signing-how]")) void save(page, target.value.startsWith("ssh:") ? { how: "ssh", public_key: target.value.slice(4) } : { how: target.value });
  });
  lifetime.listen(host.root, "pointerdown", event => { const target = event.target as Element; if (!element.hidden && !inline() && !element.contains(target) && !target.closest("[data-git-signing-open], [data-git-signing-change]")) close(false); });
}
