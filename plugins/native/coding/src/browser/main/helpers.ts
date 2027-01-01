import type { Page } from "./page.js";
import { t as uiText, escapeHtml, fileKindExtension, format, icon, renderAlert, renderBadge, type MwButtonOptions } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isAbort, pluginRequest } from "@molis-ai/molis-work-plugin-sdk/browser";
import { type StatusMessage, showFailure, el, type Lifetime, type ShowReviews } from "../dom.js";
import type { RunView, McpServer, SkillChoice } from "./shapes.js";
import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CODING_PLUGIN_ID } from "../../contract.js";
import { draw as drawAside } from "./aside.js";
import { canExport, canFork } from "./forks.js";
import { wayOfRole, type CodingWay } from "../../words.js";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import type { InteractionClient, InteractionClientHost } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { UiPageDrafts, UiPageInstructionSettings, UiPageReturns, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ReceiptActions } from "../input-receipts.js";

/** The name a session's unsent draft is kept under in this browser. */
export function draftKey(page: Page, id: string): string {
  return "molis-coding-draft:" + page.root.dataset.codingPrefix + ":" + id;
}

/** Puts the cursor in the composer (or in `node`, when one is given). */
export function toInput(page: Page, node?: HTMLElement | null) {
  (node || page.input).focus({ preventScroll: true });
}

/** Over once there is a hand on this page: what the person does here next is theirs. A modifier alone (switching windows) does nothing here. */
export function untilHand({ lifetime }: Page): AbortController {
  const over = new AbortController(), options = { capture: true, signal: over.signal };
  lifetime.listen(document, "pointerdown", () => over.abort(), options);
  lifetime.listen(document, "keydown", event => { if (!["Alt", "Control", "Meta", "Shift"].includes((event as KeyboardEvent).key)) over.abort(); }, options);
  return over;
}

/**
 * Puts the keyboard on what `find` gives, once this page has it. A press in the right column is told here before the browser has brought
 * the keyboard over, and that arrival clears whatever was focused before it. A hand on this page first keeps what it chose.
 */
export function focusWhenHere(page: Page, find: () => HTMLElement | null | undefined) {
  const { lifetime, s } = page, place = () => find()?.focus({ preventScroll: true });
  s.keyboardDue?.abort();
  if (document.hasFocus()) { place(); return; }
  const due = s.keyboardDue = untilHand(page);
  lifetime.listen(window, "focus", () => { due.abort(); place(); }, { signal: due.signal });
}

/** A round's state as the ring of the state mark draws it. */
export function phaseRing(phase: string): string {
  const rings: Readonly<Record<string, string>> = {
    starting: "starting", running: "running", compacting: "running", pausing: "paused", paused: "paused", "awaiting-input": "answer", "awaiting-review": "approval",
    completed: "round-ended", failed: "failed", stopped: "stopped", cancelled: "cancelled", "reconcile-required": "verify",
  };
  return rings[phase] || "idle";
}

/**
 * A conversation is "on show" from the moment it is opened until its tab closes or it is archived; the front page's box writes to one that is not.
 */
export function onShow(page: Page): boolean {
  return page.s.sessionOnShow && Boolean(page.s.current);
}

/** The conversation follows the newest round while the reader has not scrolled away. */
export function following(page: Page): boolean {
  return page.s.follow.state === "following";
}

/**
 * Runs a change to the conversation without moving what the reader is at: following, the newest line stays in view; read back, the part at
 * the top of the view keeps its place in it, however tall the head above became meanwhile. This is the one owner of the shift
 * (overflow-anchor is none here; a WebView may have no scroll anchoring). Everything is measured before the change; only the part that is
 * held, and where the view starts, are measured after it.
 */
export function holdPlace(page: Page, change: () => void): void {
  const { s, turns } = page, pin = !s.reportRun && following(page);
  const top = pin || s.reportRun ? 0 : turns.getBoundingClientRect().top, below = (node: Element) => node.getBoundingClientRect().bottom > top;
  // The round first, then its part: a part of a round the browser skips would have to be laid out to be measured.
  const block = pin || s.reportRun ? undefined : [...turns.querySelectorAll(":scope > [data-run]")].find(below), held = block && ([...block.children].find(below) ?? block);
  const before = held ? held.getBoundingClientRect().top - top : 0;
  change();
  if (pin) s.follow.pin();
  else if (held?.isConnected) turns.scrollTop += held.getBoundingClientRect().top - turns.getBoundingClientRect().top - before;
}

/** Draws the Host's review cards for some rounds in a container, for as long as the session stays on show. */
export function showReviews(page: Page, container: Element, refs: readonly { readonly run_id: string }[], sessionId?: string | null, workspaceId?: string | null, scope?: { readonly runSession?: string; readonly limit: number }) {
  return page.host.showReviews?.(container, refs, sessionId, workspaceId, scope, { lifetime: page.lifetime, signal: page.s.viewSignal });
}

/** Forgets the rounds held for the open session, so the next read starts from the newest. */
export function resetWindow(page: Page) {
  const { s } = page;
  s.earlierRuns = [];
  s.earlierFingerprint = "";
  s.olderViews = new Map();
  s.olderPlanEntries = [];
  s.subagentGroups = [];
  s.windowRuns = [];
  s.allRuns = [];
  s.pageLoading = false;
}

// Merged from browser/main/request.ts
/** The answer of the Host to a refused request: the Host's `code`, the HTTP `status`, and what it said. */
export interface Refusal extends Error {
  readonly code?: string;
  readonly status?: number;
  readonly body?: unknown;
}

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** The one place the page asks the Host: a path under the plugin's own route, scoped to the lifetime that mounted it. */
export function hostRequest<Answer = unknown>(host: Pick<Page["host"], "pluginRoute">, lifetime: Page["lifetime"], path: string,
  options: { method?: HttpMethod; body?: unknown; signal?: AbortSignal }): Promise<Answer> {
  return pluginRequest(host, { scope: lifetime, fallback: () => uiText.text("coding.error.request") })<Answer>(
    options.method ?? "GET", path, options.body as Record<string, unknown> | undefined, options.signal,
  );
}

/** One request to the Coding routes (the path is under the plugin's own route). A read goes with the view's signal while it is on show. */
export function api<Answer = unknown>(page: Page, path: string, method: HttpMethod = "GET", body?: unknown, requestSignal?: AbortSignal): Promise<Answer> {
  const { host, lifetime, s } = page;
  const signal = requestSignal || (method === "GET" && lifetime.visible && !s.viewSignal?.aborted ? s.viewSignal : undefined);
  const requestHost = {
    pluginRoute: (routePath: string) => host.pluginRoute(routePath),
    ...(host.readRefusal ? { readRefusal: (statusCode: number, code: unknown) => host.readRefusal?.(statusCode, code) ?? "" } : {}),
  };
  return pluginRequest(requestHost, { scope: lifetime, readRefusal: true, fallback: () => uiText.text("coding.error.request") })<Answer>(
    method, path, method === "GET" ? undefined : (body ?? {}) as Record<string, unknown>, signal,
  );
}

/** The conversation's rounds after this one, as the page has them: those are read before any earlier one. */
export function roundsAfter(page: Page, run: Pick<RunView, "ref">): readonly RunView[] {
  const { allRuns } = page.s, at = allRuns.findIndex(one => one.ref.run_id === run.ref.run_id);
  return at < 0 ? [] : allRuns.slice(at + 1);
}

/** The path of a session, or of one of its rounds. */
export function sessionPath(id: string, run?: string): string {
  return "/sessions/" + encodeURIComponent(id) + (run === undefined ? "" : "/runs/" + encodeURIComponent(run));
}

/** Says something on the page on show, over the box; an error is marked as one. */
export function status(page: Page, message: StatusMessage, error = false): void {
  const { lifetime, q, s } = page;
  if (!lifetime.alive) return;
  const node = q(s.sessionOnShow ? "[data-coding-status]" : "[data-coding-home-status]");
  if (typeof message === "string") node.textContent = message;
  else {
    if (isAbort(message.error)) return;
    showFailure(node, message.error, message.context, message.steps);
  }
  node.dataset.error = String(error || typeof message !== "string");
}

// Merged from browser/main/rules.ts
/**
 * 「本轮设置」 (screen-polish §6.7), opened from ＋: the model's rows (composer-model.ts) and, under 「规则 N」, what the latest round was
 * given to follow (specs/coding-harness-optimization/batch12-design.md §3.6, §3.7): the project's own instructions and the
 * repository's instruction files, each as that round recorded it. N counts the files only. Why the files were not read, and the
 * button that changes it, come from the project as it is now; a round never shows files it did not record (an older round says it
 * recorded none).
 */
const round = (page: Page): RunView | null => page.s.current && page.s.sessionOnShow ? page.s.lastRun : null;

/** 「规则 N」 as the dialog's heading and ＋ say it, and the one line saying where the rules stand. */
function rulesWord(page: Page): { label: string; title: string } {
  const { readText } = page, recorded = round(page)?.frozen.instructions;
  return { label: recorded?.trusted ? readText("coding.rules.count", { count: recorded.files.length }) : readText("coding.rules.label"),
    title: !round(page) ? readText("coding.rules.title") : !recorded ? readText("coding.rules.unrecorded") : recorded.trusted ? readText("coding.rules.title") : readText("coding.rules.not-loaded") };
}

/** What ＋ says beside 「本轮设置」: the model chosen and the rules, so both are read without opening it. */
export function roundSettingsHint(page: Page): string {
  const model = page.refs.composerModels.summary();
  return [model || page.readText(page.s.state.models.length ? "coding.model.choose-first" : "coding.model.none"), rulesWord(page).label].join(" · ");
}

/**
 * Opens 「本轮设置」; `on` puts the focus on the model's choice (`/model`). It is opened from the bar's ＋ or `/`, which are the
 * workbench's and outside this page, so closing it gives the focus back to the bar's box rather than leaving it in the page.
 */
export function openRoundSettings(page: Page, on?: "model"): void {
  const dialog = page.q<HTMLDialogElement>("[data-coding-rules-dialog]");
  drawRules(page);
  if (!dialog.open) {
    dialog.addEventListener("close", () => page.refs.composer?.focus(), { once: true });
    dialog.showModal();
  }
  if (on) dialog.querySelector<HTMLElement>("[data-coding-model]")?.focus({ preventScroll: true });
}

/** 「规则 N」 over the rules, kept as the latest round stands (the composer's redraw calls it), so it is right the moment 「本轮设置」 opens. */
export function drawRulesLabel(page: Page): void {
  const word = rulesWord(page), label = page.q("[data-coding-rules-label]");
  if (label.textContent !== word.label) label.textContent = word.label;
  label.title = word.title;
}

/** The two groups: the project's own instructions, then the repository's files; the second says why none were read, when none were. */
function drawRules(page: Page): void {
  const { readText, q } = page, run = round(page);
  const body = q("[data-coding-rules-body]");
  drawRulesLabel(page);
  const project = (run?.frozen.prompts ?? []).filter(prompt => prompt.layer === "project");
  const projectRows = project.map(() => row({ kind: "txt", name: readText("coding.rules.project-prompt"), size: "" }));
  body.innerHTML = group({ glyph: "book", title: readText("coding.rules.project"), count: project.length ? String(project.length) : "",
    rows: projectRows, note: run ? project.length ? "" : readText("coding.rules.project-none") : readText("coding.rules.no-round") }) + files(page, run);
}

function files(page: Page, run: RunView | null): string {
  const { readText, s } = page, recorded = run?.frozen.instructions, now = s.state.instructions;
  const title = readText("coding.rules.files");
  if (run && !recorded) return group({ glyph: "file", title, rows: [], note: readText("coding.rules.unrecorded") });
  if (recorded?.trusted) {
    const at = run?.started_at ? format.date(run.started_at, "time") : "";
    const rows = recorded.files.map(file => row({ kind: extension(file.path), name: file.path, size: readText("coding.rules.chars", { count: file.chars }),
      title: readText("coding.rules.fingerprint", { hash: file.sha256.slice(0, 12) }),
      state: file.truncated ? renderBadge({ label: readText("coding.rules.truncated"), tone: "warning" }) : renderBadge({ label: readText("coding.rules.in-effect"), tone: "success" }) }));
    return group({ glyph: "file", title, count: String(recorded.files.length), caption: at ? readText("coding.rules.as-of", { time: at }) : "", rows,
      note: recorded.files.length ? "" : readText("coding.rules.files-none") });
  }
  // Not read in that round, or no round yet: the next round reads them when the project trusts its output now.
  if (now?.trusted) return group({ glyph: "file", title, rows: [], note: readText(run ? "coding.rules.next-reads" : "coding.rules.will-read") });
  return group({ glyph: "file", title, rows: [] }) + notLoaded(page, now?.why_not);
}

function notLoaded(page: Page, why: "default_output" | "off" | "not_chosen" | undefined): string {
  const { readText } = page;
  const settings = page.q<HTMLElement>("[data-coding-rules-dialog]").dataset.codingRulesSettings;
  const action: MwButtonOptions | null = why === "default_output"
    ? settings ? { label: readText("coding.rules.open-settings"), variant: "primary", href: settings, attrs: { "data-coding-rules-settings-link": "" } } : null
    : why ? { label: readText("coding.rules.confirm"), variant: "primary", attrs: { "data-coding-rules-confirm": "" } } : null;
  const reason = why === "default_output" ? readText("coding.rules.not-loaded-default") : why === "off" ? readText("coding.rules.not-loaded-off")
    : why === "not_chosen" ? readText("coding.rules.not-loaded-unconfirmed") : readText("coding.rules.not-loaded-unknown");
  return renderAlert({ title: readText("coding.rules.not-read"), body: reason, tone: "warning", role: null, ...(action ? { actions: [action] } : {}),
    attrs: { "data-coding-rules-not-loaded": why ?? "" } });
}

/** 「读取这个文件夹的说明文件」: the Host asks the person in its own dialog; once it is on, the page reads the project again. */
export async function confirmRules(page: Page, button: HTMLButtonElement): Promise<void> {
  button.disabled = true;
  try {
    page.s.state.instructions = await page.host.readInstructions();
    drawRules(page);
    // The button is gone with the redraw; the menu keeps focus on its own close control.
    page.q<HTMLElement>("[data-coding-rules-close]").focus({ preventScroll: true });
  } catch (error) {
    // The Host's refusal carries its status and is an error; a "no" in the Host's dialog carries none and is only a note. One line
    // either way: a second try replaces the first's, and focus stays on the button the person pressed.
    const refused = typeof (error as { status?: unknown } | null)?.status === "number";
    const body = page.q("[data-coding-rules-body]");
    body.querySelector("[data-coding-rules-said]")?.remove();
    if (!isAbort(error)) {
      const line = document.createElement("p");
      line.className = refused ? "coding-rules__error" : "coding-rules__note";
      line.setAttribute("role", refused ? "alert" : "status");
      line.dataset.codingRulesSaid = "";
      showFailure(line, error);
      body.append(line);
    }
    button.disabled = false;
    button.focus({ preventScroll: true });
  }
}

function group(options: { glyph: "book" | "file"; title: string; caption?: string; count?: string; rows: readonly string[]; note?: string }): string {
  return `<section class="mw-file-group coding-rules__group" data-slot="file-group"><div class="mw-file-group__head"><span class="mw-file-group__ic">${icon(options.glyph)}</span>`
    + `<span class="mw-file-group__text"><strong>${escapeHtml(options.title)}</strong>${options.caption ? `<small>${escapeHtml(options.caption)}</small>` : ""}</span>`
    + `${options.count ? `<span class="mw-file-group__count">${escapeHtml(options.count)}</span>` : ""}</div>`
    + `${options.rows.length ? `<ul class="mw-file-list">${options.rows.join("")}</ul>` : ""}${options.note ? `<p class="mw-file-group__note">${escapeHtml(options.note)}</p>` : ""}</section>`;
}

function row(options: { kind: string; name: string; size: string; title?: string; state?: string }): string {
  return `<li class="mw-file-row" data-slot="file-row"${options.title ? ` title="${escapeHtml(options.title)}"` : ""}><span class="mw-file-row__label"><span class="mw-file-kind mw-file-kind--${escapeHtml(options.kind)}" data-slot="file-kind">${escapeHtml(options.kind.toUpperCase())}</span>`
    + `<span class="mw-file-row__name">${escapeHtml(options.name)}</span></span><span class="mw-file-row__size">${escapeHtml(options.size)}</span>${options.state ?? ""}</li>`;
}

/** The one shared file-kind rule (the component board and onboarding use it too), so `.env*` is ENV here as well. */
const extension = (path: string): string => fileKindExtension(path);

// Merged from browser/main/composer-state.ts
/** How a round works unless the person said otherwise: it does the work, where the runtime can. */
export const defaultWay = (page: Page): CodingWay => page.s.writes === false ? "discuss" : "execute";

/** What the empty box asks for while a round only looks; never inferred from the words sent. */
const READ_ONLY_PROMPTS = { discuss: "coding.composer.placeholder-discuss", plan: "coding.composer.placeholder-plan", review: "coding.composer.placeholder-review" } as const;

/** A round of the session on show is under way (paused included): words go to it, and stop and pause are offered. */
export const roundActive = (page: Page) => Boolean(page.s.lastRun && !isTerminalOrReconcilingAgentPhase(page.s.lastRun.phase));

/** How the round the words sent now go to works: the one under way, else the next. */
export const wayNow = (page: Page): CodingWay => roundActive(page) ? wayOfRole(page.s.lastRun!.frozen.role_id) ?? page.s.intent : page.s.intent;

/** The empty box asks for what the round is for, and says first when it changes no files. */
export function promptOf(page: Page): string {
  const way = wayNow(page);
  // A review runs commands, so nothing says of one under way that it changes no files.
  if (way === "review" && roundActive(page)) return page.readText("coding.composer.placeholder");
  if (page.s.brought.get(page.s.current)?.length) return page.readText("coding.aside.placeholder-brought");
  return page.readText(way === "execute" ? page.s.sessionOnShow && page.s.allRuns.length ? "coding.composer.placeholder" : "coding.composer.placeholder-first"
    : roundActive(page) ? "coding.composer.placeholder-readonly-round" : READ_ONLY_PROMPTS[way]);
}

/**
 * The composer and what sets the next round (each a button by the box opening a dialog of that name) are shut while a session is
 * made, until its first read, and while sending.
 */
export function unread(page: Page): boolean {
  return page.s.creating || !page.refs.draft.owns(page.s.current);
}

export function sessionSending(page: Page, id = page.s.current): boolean {
  return Boolean(id && page.s.sendingSessions?.has(id));
}

export function shut(page: Page): boolean {
  return sessionSending(page) || unread(page);
}

// Merged from browser/main/methods.ts
interface SourceRow { readonly server: string; readonly configuration_version: number; readonly label: string; readonly resources: readonly unknown[]; readonly available: boolean }

const sourceKey = (ref: { readonly server: string; readonly configuration_version: number }) => JSON.stringify([ref.server, ref.configuration_version]);
const connected = (server: McpServer) => server.enabled && server.health === "connected";

/** A checkbox row of a picker: the box and its words. */
function checkRow(checked: boolean, disabled: boolean, text: string) {
  const row = el("label", "", "mw-check-row"), check = el("input", "", "mw-check");
  check.type = "checkbox";
  check.checked = checked;
  check.disabled = disabled;
  row.append(check, el("span", text));
  return { row, check };
}

/** The servers whose resources can be read, and those the session chose that are gone. */
function drawMcpSources(page: Page, list: HTMLElement) {
  const { readText, lifetime } = page, { s } = page, servers = s.state.mcp || [];
  const sources: SourceRow[] = servers.filter(server => server.resources?.length).map(server => ({ server: server.id, configuration_version: server.version, label: server.label, resources: server.resources ?? [], available: connected(server) }));
  for (const selected of s.mcpSourceChoices) {
    if (!sources.some(item => sourceKey(item) === sourceKey(selected))) {
      sources.push({ ...selected, label: servers.find(server => server.id === selected.server)?.label || selected.server, resources: [], available: false });
    }
  }
  for (const source of sources) {
    const chosen = s.mcpSourceChoices.some(item => sourceKey(item) === sourceKey(source));
    const { row, check } = checkRow(chosen, !source.available && !chosen, source.label + " · " + (source.available ? readText("coding.mcp.source", { count: source.resources.length }) : readText("coding.mcp.source-unavailable")));
    lifetime.listen(check, "change", () => {
      s.mcpSourceChoices = s.mcpSourceChoices.filter(item => sourceKey(item) !== sourceKey(source));
      if (check.checked) s.mcpSourceChoices.push({ server: source.server, configuration_version: source.configuration_version });
    });
    list.append(row);
  }
  return sources.length;
}

export function renderMcp(page: Page) {
  const { readText } = page;
  const list = page.q("[data-coding-mcp-list]");
  list.replaceChildren();
  if (!drawMcpSources(page, list)) list.textContent = readText("coding.mcp.none");
}


function methodTitle(title: string, tag: "span" | "h3"): HTMLElement {
  const heading = el(tag), name = el("span", title);
  name.translate = false;
  heading.append(name);
  return heading;
}

/** A Skill's opening as the catalog keeps it: the menu reads no body (the round's start does). */
function showExcerpt(page: Page, skill: SkillChoice) {
  const doc = page.q("[data-coding-method-document]");
  doc.hidden = false;
  const excerpt = el("p", skill.excerpt); excerpt.translate = false;
  doc.replaceChildren(methodTitle(skill.name, "h3"), excerpt);
  doc.scrollIntoView({ block: "nearest" });
}

/** One Skill of the catalog: its box, its words, and its opening. */
function methodRow(page: Page, skill: SkillChoice): HTMLElement {
  const { readText, lifetime } = page, { s } = page, key = skillSelectionKey(skill.ref);
  const row = el("div", "", "mw-field"), label = el("label", "", "mw-check-row"), check = el("input", "", "mw-check");
  const chosen = s.methodChoices.some(ref => skillSelectionKey(ref) === key);
  check.type = "checkbox";
  check.checked = chosen;
  // Another plugin's `manual` Skill is named only in the Assistant; one already kept can still be cleared.
  check.disabled = !chosen && (!skill.available || skill.assistant_only);
  label.append(check, methodTitle(skill.name, "span"));
  lifetime.listen(check, "change", () => {
    s.methodChoices = s.methodChoices.filter(ref => skillSelectionKey(ref) !== key);
    if (check.checked) s.methodChoices.push(structuredClone(skill.ref));
  });
  const read = el("button", readText("coding.method.read"), "mw-btn mw-btn--ghost");
  read.type = "button";
  read.dataset.codingMethodOpen = key;
  read.setAttribute("aria-label", readText("coding.method.read-label", { name: skill.name }));
  lifetime.listen(read, "click", () => showExcerpt(page, skill));
  const heading = el("div", "", "coding-method-heading");
  heading.append(label, read);
  const note = skill.assistant_only ? readText("coding.method.assistant-only", { summary: skill.description })
    : skill.available ? skill.description : readText("coding.method.unavailable", { summary: skill.description });
  const description = el("small", note);
  description.translate = !skill.available || skill.assistant_only;
  row.append(heading, description);
  return row;
}

export function renderMethods(page: Page) {
  const { readText, lifetime, q } = page, { s } = page;
  const list = q("[data-coding-method-list]"), needle = q<HTMLInputElement>("[data-coding-method-search]").value.trim().toLocaleLowerCase();
  list.replaceChildren();
  const catalog = s.state.skills || [], rows = needle ? catalog.filter(item => {
    const { name, description } = item;
    return (name + " " + description).toLocaleLowerCase().includes(needle);
  }) : catalog;
  for (const skill of rows) list.append(methodRow(page, skill));
  if (!rows.length) list.append(el("p", needle ? readText("coding.method.no-match") : readText("coding.method.none")));
  for (const ref of s.methodChoices.filter(item => !catalog.some(skill => skillSelectionKey(skill.ref) === skillSelectionKey(item)))) {
    const remove = el("button", readText("coding.method.remove-gone", { method: ref.skill_id }), "mw-btn");
    remove.type = "button";
    lifetime.listen(remove, "click", () => {
      s.methodChoices = s.methodChoices.filter(item => item !== ref);
      renderMethods(page);
    });
    list.append(remove);
  }
}

export function openMethods(page: Page) {
  const { q } = page, { s } = page;
  if (shut(page)) return;
  s.methodChoices = [...structuredClone(s.methodSelections.get(s.current) || [])];
  q<HTMLInputElement>("[data-coding-method-search]").value = "";
  q("[data-coding-method-document]").hidden = true;
  q("[data-coding-method-error]").textContent = "";
  renderMethods(page);
  q<HTMLDialogElement>("[data-coding-method-dialog]").showModal();
}

// Merged from browser/main/host.ts
/** What the workbench's shared receipt draws (`host.receipts`, the same as the Assistant's). */
export interface HostReceipts {
  line(owner: Element, turn: unknown, round?: unknown, act?: ReceiptActions): HTMLElement | null;
  tray(owner: Element, queued: readonly unknown[] | undefined, round?: unknown, act?: Pick<ReceiptActions, "withdraw">): HTMLElement | null;
  /** The words for a plan step's state, the same everywhere a step is shown. */
  step(state: string): string;
  /** The person's words that one reply of a round was made on reading, as the conversation shows them. */
  source(owner: Element, runId: string, readBy: string): { readonly text: string; open(): void } | undefined;
  redraw(owner: Element): void;
}

/** A card made interactive by the Host (the shared question card): what it holds, and how to close it. */
export type HostInteraction = InteractionClient;

/** What the workbench gives Coding's page (`host`): navigation, the shared receipts and reviews, and the page's own requests. */
export interface CodingHost extends Pick<UiPluginClientHost, "download" | "closeItem" | "checksCard" | "surfaceCard" | "onRefresh" | "showToast" | "projectId" | "route" | "runs" | "boards" | "messages" | "recordSelected"> {
  readonly root: HTMLElement;
  /** Makes the page's lifetime from its root; none when the root is gone or already mounted. */
  mountPluginClient(root: Element): Lifetime | null;
  /** The Manifest identity this page runs under; presentation only. */
  readonly pluginId: string;
  /** A relative path under this plugin's Manifest identity and current project. */
  pluginRoute(path: string): string;
  /** The page's user-facing words for a refused request, when the Host has them. */
  readRefusal?(status: number, code: unknown): string | undefined;
  showReviews?: ShowReviews;
  /** The platform draws its network menu in the place given, for the conversation shown (`UiPageNetwork`). */
  showNetwork(place: Element, session: { readonly runtime_id: string; readonly session_id: string } | null): void;
  /** The platform says in the place given what it kept in the person's memory from the conversation shown (`UiPageMemory`). */
  showKept(place: Element, about: { readonly session_id: string; readonly scene: string } & ({ readonly since: string } | { readonly memory_ids: readonly string[] }) | { readonly kind: string; readonly id: string; readonly name: string } | null): void;
  openItem(kind: string, id: string, title?: string): void;
  openBeside?(kind: string, id?: string, title?: string): void;
  openPlugin?(kind: string): void;
  surfaceFor?(kind: string): string | null;
  revealTask?(): void;
  receipts: HostReceipts;
  interaction(card: HTMLElement, options: InteractionClientHost): HostInteraction;
  /** An action this page declared, or another plugin's it depends on, as the person. */
  invokeAction<Output = unknown>(reference: import("@molis-ai/molis-work-contracts/platform/actions").ActionReference, input: unknown, options?: { readonly readOnly?: boolean }): Promise<Output>;
  addWorkspace(): Promise<{ readonly workspace_id: string } | null>;
  /** Turns on reading the output's instruction files after the Host's own dialog (`UiPageWorkspaces.readInstructions`); refused when declined. */
  readInstructions(): Promise<UiPageInstructionSettings>;
  confirm(question: string): Promise<boolean>;
  /** The platform's drafts and the way to the settings and back (specs/draft-and-return §2.4); main/returns.ts uses them. */
  readonly view: import("@molis-ai/molis-work-contracts/platform/ui").UiPageView;
  readonly drafts: UiPageDrafts;
  readonly returns: UiPageReturns;
}

// Merged from browser/main/answered.ts
export { codingQuestionAnswered as questionAnswered } from "../../page/question-answered-client.js";

// Merged from browser/main/controls.ts
/** Materials are picked in the one picker of project knowledge (specs/project-knowledge PMAT-17); the page holds the whole choice it hears back for the session that asked. */
export async function openMaterials(page: Page) {
  const { lifetime } = page, { draft } = page.refs, { s } = page;
  const id = s.current, ticket = ++s.materialTicket;
  if (document.documentElement.dataset.knowledgePicker !== "1") {
    status(page, uiText.text("coding.material.picker-unavailable"), true);
    return;
  }
  try {
    await draft.flush();
  } catch (error) {
    if (lifetime.alive) status(page, { error });
    return;
  }
  if (s.current !== id || ticket !== s.materialTicket) return;
  document.dispatchEvent(new CustomEvent("molis-work:knowledge-pick", { detail: { request_id: "coding:" + id + ":" + ticket, selected: structuredClone(s.materialSelections.get(id) || []) } }));
}

/** A stored choice can still name a folder the project no longer lists. */
export const listedWorkspace = ({ s }: Page) => s.workspaceId && s.state.workspaces?.some(item => item.workspace_id === s.workspaceId) ? s.workspaceId : "";

/**
 * The composer as the page stands: held while the session is unread or a round is being started by another button (its own send
 * lets the person go on writing), running while a round is under way, and drawn again only when what its bar shows changed, so an
 * open select is never closed under the person.
 */
export function drawComposer(page: Page) {
  const { readText, q, refs, root, s } = page, composer = refs.composer;
  if (!composer) return;
  // The box asks beside a conversation: what follows is about a conversation's own.
  if (s.aside) { drawAside(page); composer.refresh(); return; }
  const active = roundActive(page), busy = sessionSending(page);
  const composerBusy = Boolean(s.composerSendingSessions?.has(s.current));
  // A subtask's tab without its own input yet (being read, or not readable): nothing said then may go to the conversation instead.
  const subtask = root.dataset.codingShowing === "child";
  composer.hold(unread(page) ? readText("coding.composer.reading-session") : subtask ? readText("coding.records.subtask-unread") : busy && !composerBusy ? readText("coding.composer.busy") : null);
  composer.setRunning(active);
  const title = s.state.sessions.find(item => item.session_id === s.current)?.title ?? "";
  const drawn = JSON.stringify([s.current, s.sessionOnShow, s.record, title, active, s.lastRun?.phase, busy, wayNow(page), s.writes, refs.composerModels.summary(), s.lastRun?.frozen.instructions?.trusted, s.lastRun?.frozen.instructions?.files.length, s.brought.get(s.current), canFork(page), canExport(page), counts(page), unread(page), s.workspaceId, listedWorkspace(page), s.state.models.length, s.state.workspaces?.length ?? 0, s.recovery, s.checkpointBusy]);
  if (drawn !== s.composerDrawn) {
    s.composerDrawn = drawn;
    page.input.placeholder = promptOf(page);
    composer.refresh();
    refs.nextRound?.();
  }
  drawRulesLabel(page);
  q("[data-coding-memory-open]").hidden = !s.current;
  q<HTMLButtonElement>("[data-coding-aside-open]").disabled = !s.runtimeSessionId;
  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-coding-fork]")) button.disabled = !canFork(page);
  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-coding-export]")) button.disabled = !canExport(page);
  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-coding-workspace-open],[data-coding-goal-open],[data-coding-worktrees-open]")) button.disabled = shut(page);
}

/** What the next round is given, as ＋ counts it (materials, Character, MCP materials, methods). */
export function counts(page: Page) {
  const { s } = page, id = s.current;
  return {
    materials: (s.materialSelections.get(id) || []).length, character: s.characterSelections.get(id) ?? null,
    mcp: (s.mcpSourceSelections.get(id) || []).length, methods: (s.methodSelections.get(id) || []).length,
  };
}

/** The rewind buttons of the checkpoints list are for an idle session: going back is the person's own change of files, whatever the next round may do. */
function checkpointButtons(page: Page, active: boolean) {
  const { q } = page, { s } = page;
  const busy = sessionSending(page);
  q<HTMLButtonElement>("[data-coding-checkpoints-refresh]").disabled = !s.current || s.checkpointLoading;
  q("[data-coding-checkpoints-list]").querySelectorAll("button").forEach(button => {
    button.disabled = Boolean(active || busy || s.recovery || s.checkpointBusy || s.checkpointLoading);
    button.title = active ? uiText.text("coding.run.wait-end") : s.checkpointBusy ? uiText.text("coding.checkpoints.busy") : "";
  });
}

/** Draws what the composer and the next round's choices may do now. */
export function controls(page: Page) {
  const { lifetime } = page, { composerModels } = page.refs, { s } = page;
  if (!lifetime.alive) return;
  const active = roundActive(page), busy = sessionSending(page);
  composerModels.controls({ active, sending: busy || unread(page), run: s.lastRun });
  drawComposer(page);
  checkpointButtons(page, active);
}

// Merged from browser/main/click-types.ts
/** What a click rule does with the control that was pressed. */
export type ClickRun = (page: Page, target: HTMLButtonElement, event: MouseEvent) => unknown;

/** A control the page's markup marks by an attribute, and what pressing it does. */
export type ClickRule = readonly [selector: string, run: ClickRun];

/** What a session was given of the person's memories and noted: the platform's block beside it (「本次会话记忆」). */
export const memoryOf = (host: Page["host"], id: string) => ({ view: "round", session: { kind: "coding", id, project_id: host.projectId(), plugin_id: CODING_PLUGIN_ID } });
/** The place right under the latest answer, once it is over: there the platform says what it kept from this conversation since the person last spoke. */
export function keptPlace({ host, s, turns }: Page, block?: HTMLElement, since?: string): HTMLElement[] {
  let place = turns.querySelector<HTMLElement>("[data-coding-kept]");
  if (place && (!since || place.parentElement !== block)) { host.showKept(place, null); place.remove(); place = null; }
  if (!block || !since) return [];
  if (!place) { place = el("div", "", "coding-kept"); place.dataset.codingKept = ""; block.append(place); }
  host.showKept(place, { session_id: s.current, scene: "coding", since });
  return [place];
}
/** The memories an answer was given are named by the platform behind the open line that counts them. */
export function lookedPlaces({ host, s }: Page, within: Element): void {
  for (const place of within.querySelectorAll<HTMLElement>("[data-coding-memory-looked]")) {
    const ids = place.dataset.codingMemoryLooked!.split(" ");
    host.showKept(place, s.current && place.checkVisibility() ? { session_id: s.current, scene: "coding", memory_ids: ids } : null);
  }
}
/** The browser beside the page, on this conversation's own page. */
export const openBrowserPanel = (): void => { document.dispatchEvent(new CustomEvent("molis:side-open", { cancelable: true, detail: { tab: "browser", focus: true } })); };
/** Another session is on show, or a round of this one has ended: the block goes along if it is open on one from here. */
export function followMemory({ host, s }: Page): void {
  const now = s.current + " " + (s.lastRun && isTerminalOrReconcilingAgentPhase(s.lastRun.phase) ? s.lastRun.ref.run_id : "");
  if (now === s.memoryFollowed) return;
  s.memoryFollowed = now;
  host.messages.send({ type: "molis:side-open", tab: "memory", follow: true, target: s.current ? memoryOf(host, s.current) : { view: "round", none: CODING_PLUGIN_ID } });
}
