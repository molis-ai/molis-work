import { createImeGuard, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc, icon, renderSettingRow } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { KeyKnown, SigningView } from "../signing-schemas.js";
import { begin, inFolder, request, type GitPage } from "./page.js";
import { prepare, refreshPrepared } from "./source.js";

const uiText = globalThis.t;

/** What the box shows: the project's choice, and whether GitHub lists the chosen key (`undefined` while it is asked). */
interface Shown { readonly view: SigningView; known: boolean | null | undefined }
const shown = new WeakMap<GitPage, Shown>();
const COMMITS = new Set(["commit", "merge", "pull"]);
/** Whether what waits makes a commit, and can be asked again with another signature. */
const canResign = (page: GitPage): boolean => page.waiting?.outcome === "pending" && page.asked?.reviewId === page.waiting.reviewId && COMMITS.has(page.asked.operation.action);

const seal = (good: boolean, words: string) => `<span class="git-seal"${good ? "" : " data-no"}>${icon(good ? "check" : "alert")}${words}</span>`;

function signedNow({ view, known }: Shown): string {
  if (view.how === "none") return "";
  if (view.how === "git") return view.configured.signs_with ? seal(true, uiText("git.signing.git-signs", { key: view.configured.signs_with })) : seal(false, uiText("git.signing.git-unsigned"));
  if (!view.key!.held) return seal(false, uiText("git.signing.key-gone"));
  return known === undefined ? `<span class="git-seal">${uiText("git.signing.asking")}</span>` : known === null ? "" : known ? seal(true, uiText("git.signing.known")) : seal(false, uiText("git.signing.unknown"));
}

export function signingHtml(state: Shown): string {
  const { view, known } = state, { configured, identity } = view, chosen = view.how === "ssh" ? "ssh:" + view.key!.public_key : view.how;
  const keys = view.how === "ssh" && !view.key!.held ? [view.key!, ...view.keys] : view.keys;
  const option = (value: string, label: string) => `<option value="${esc(value)}"${value === chosen ? " selected" : ""}>${label}</option>`;
  const missing = view.missing === "git-too-old" ? uiText.text("git.signing.git-too-old") : view.missing === "no-agent" ? uiText.text("git.signing.no-agent") : view.keys.length ? undefined : uiText.text("git.signing.no-keys");
  const by = configured.name && configured.email ? `${configured.name} <${configured.email}>` : null;
  const field = (name: "name" | "email", label: string) => `<input class="mw-input mw-input--sm" data-git-identity="${name}" aria-label="${label}" placeholder="${esc(configured[name] ?? uiText.text("git.signing.not-set"))}" value="${esc(identity?.[name] ?? "")}" autocomplete="off" spellcheck="false">`;
  return `<header><h2>${uiText("git.signing.title")}</h2><small>${uiText("git.signing.scope")}</small><button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only" data-git-signing-close aria-label="${uiText("git.signing.close")}">${icon("x")}</button></header>
    ${renderSettingRow({ name: uiText.text("git.signing.how"), ...(missing ? { hint: missing } : {}), detail: signedNow(state), control: `<select class="mw-select mw-select--sm" data-git-signing-how aria-label="${uiText("git.signing.how")}">${
      keys.map(key => option("ssh:" + key.public_key, uiText("git.signing.ssh", { key: key.name || key.public_key.split(" ")[0]! }))).join("")}${option("git", uiText("git.signing.as-git"))}${option("none", uiText("git.signing.none"))}</select>` })}
    ${view.how === "ssh" && known === false ? renderSettingRow({ name: uiText.text("git.signing.add"), hint: uiText.text("git.signing.add-hint"), control: `<button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-git-key-copy><span>${uiText("git.signing.copy")}</span></button><a class="mw-btn mw-btn--secondary mw-btn--sm" href="https://github.com/settings/ssh/new" target="_blank" rel="noopener noreferrer">${uiText("git.signing.open-github")}</a>` }) : ""}
    ${renderSettingRow({ name: uiText.text("git.signing.identity"), hint: by ? uiText.text("git.signing.identity-default", { who: by }) : uiText.text("git.signing.identity-missing"), detail: identity ? `<span>${uiText("git.signing.identity-verify")}</span>` : "", control: `<span class="git-identity">${field("name", uiText("git.signing.name"))}${field("email", uiText("git.signing.email"))}</span>` })}
    <p class="git-say" data-git-signing-say role="status"></p>`;
}

const box = (page: GitPage) => page.q("[data-git-signing]");
/** Offered beside a review that still waits; once it is decided, the choice opened there goes with the offer. */
export function paintResigning(page: GitPage): void {
  const offered = canResign(page), element = box(page);
  page.q("[data-git-signing-change]").hidden = !offered;
  if (!offered && element.hasAttribute("data-inline")) element.hidden = true;
}
function draw(page: GitPage): void {
  const state = shown.get(page), element = box(page);
  if (!state || element.hidden) return;
  const held = document.activeElement instanceof HTMLElement && element.contains(document.activeElement) ? ["data-git-signing-how", "data-git-identity"].map(name => document.activeElement!.hasAttribute(name) ? `[${name}${document.activeElement!.getAttribute(name) ? `="${document.activeElement!.getAttribute(name)}"` : ""}]` : "").join("") : "";
  element.innerHTML = signingHtml(state);
  if (held) element.querySelector<HTMLElement>(held)?.focus({ preventScroll: true });
}

/** Asked only for a key chosen here: whether GitHub will show its commits as verified. */
async function askGithub(page: GitPage): Promise<void> {
  const state = shown.get(page);
  if (!state || state.view.how !== "ssh" || !state.view.key!.held) return;
  try { state.known = (await request<KeyKnown>(page, "/signing/known?" + new URLSearchParams({ public_key: state.view.key!.public_key }))).known; }
  catch (error) { if (isAbort(error)) return; state.known = null; }
  if (shown.get(page) === state) draw(page);
}

/** Over the page under what opened it; or, at a review, in the page's flow above it: the review card is the platform's and covers whatever lies over its place. */
async function open(page: GitPage, by: HTMLElement): Promise<void> {
  const element = box(page), inFlow = by.closest("[data-git-signing-place]");
  (inFlow ?? page.host.root).append(element);
  element.toggleAttribute("data-inline", inFlow !== null);
  element.hidden = false;
  element.innerHTML = `<p class="git-say" role="status">${uiText("git.signing.reading")}</p>`;
  const frame = page.host.root.getBoundingClientRect(), at = by.getBoundingClientRect();
  element.style.top = inFlow ? "" : Math.max(8, at.bottom - frame.top + 4) + "px";
  element.style.left = inFlow ? "" : Math.max(8, Math.min(at.left - frame.left, frame.width - element.offsetWidth - 8)) + "px";
  try {
    shown.set(page, { view: await request<SigningView>(page, inFolder("/signing", page.workspace)), known: undefined });
    draw(page);
    element.querySelector<HTMLElement>("[data-git-signing-how]")?.focus({ preventScroll: true });
    await askGithub(page);
  } catch (error) { if (!isAbort(error)) molisWorkRequest.show(element.querySelector<HTMLElement>(".git-say")!, error, uiText.text("git.error.read-failed")); }
}

/** Saves the choice, then asks again for what waits: a review cannot be changed, so the old one is taken back first. */
async function save(page: GitPage, change: { how?: string; public_key?: string; identity?: SigningView["identity"] }): Promise<void> {
  const state = shown.get(page);
  if (!state) return;
  const { view } = state, end = begin(page), how = change.how ?? view.how;
  try {
    const next = await request<SigningView>(page, "/signing", "POST", { workspace_id: page.workspace, how, ...(how === "ssh" ? { public_key: change.public_key ?? view.key!.public_key } : {}), identity: change.identity === undefined ? view.identity : change.identity });
    shown.set(page, { view: next, known: next.key?.public_key === view.key?.public_key ? state.known : undefined });
    draw(page);
    if (canResign(page)) await askAgain(page);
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
  await prepare(page, asked.operation, asked.title);
  // The new card says it: the choice made way for it (`paintResigning`), and the focus goes back to what opened it.
  if (box(page).hasAttribute("data-inline")) page.q("[data-git-signing-change]").focus({ preventScroll: true });
  page.heard.textContent = uiText.text("git.signing.asked-again");
}

export function installSigning(page: GitPage): void {
  const { lifetime, host, q } = page, element = box(page), more = host.root.querySelector<HTMLElement>(".git-more > summary")!, change = q("[data-git-signing-change]");
  const inline = () => element.hasAttribute("data-inline");
  const close = (focus = true) => { if (element.hidden) return; element.hidden = true; if (focus) (inline() ? change : more).focus({ preventScroll: true }); };
  const ime = createImeGuard();
  ime.bind(element, lifetime.signal);
  lifetime.listen(q("[data-git-signing-open]"), "click", () => void open(page, more));
  lifetime.listen(change, "click", () => { if (inline() && !element.hidden) close(); else void open(page, change); });
  lifetime.listen(element, "keydown", event => {
    const key = event as KeyboardEvent;
    if (ime.isActive(key)) return;
    if (key.key === "Escape") { key.preventDefault(); key.stopPropagation(); close(); }
    else if (key.key === "Enter" && (key.target as HTMLElement).matches("[data-git-identity]")) { key.preventDefault(); (key.target as HTMLElement).blur(); }
  });
  lifetime.listen(element, "click", event => {
    const target = event.target as Element;
    if (target.closest("[data-git-signing-close]")) { close(); return; }
    const copy = target.closest<HTMLButtonElement>("[data-git-key-copy]"), key = shown.get(page)?.view.key;
    if (copy && key) { void navigator.clipboard.writeText(`${key.public_key} ${key.name}`.trim()).then(() => { copy.querySelector("span")!.textContent = uiText.text("git.signing.copied"); }, () => undefined); return; }
    const link = target.closest<HTMLAnchorElement>("a[href]");
    if (link && globalThis.molisWorkOpenExternalUrl) { event.preventDefault(); void globalThis.molisWorkOpenExternalUrl(link.href); }
  });
  lifetime.listen(element, "change", event => {
    const target = event.target as HTMLInputElement | HTMLSelectElement;
    if (target.matches("[data-git-signing-how]")) { void save(page, target.value.startsWith("ssh:") ? { how: "ssh", public_key: target.value.slice(4) } : { how: target.value }); return; }
    if (!target.matches("[data-git-identity]")) return;
    const [name, email] = ["name", "email"].map(part => element.querySelector<HTMLInputElement>(`[data-git-identity=${part}]`)!.value.trim());
    // Both or neither: half an identity waits for the other half.
    if (name && email) void save(page, { identity: { name, email } }); else if (!name && !email) void save(page, { identity: null });
  });
  lifetime.listen(host.root, "pointerdown", event => { const target = event.target as Element; if (!element.hidden && !inline() && !element.contains(target) && !target.closest("[data-git-signing-open], [data-git-signing-change]")) close(false); });
}
